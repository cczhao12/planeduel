package app

import (
	"encoding/json"
	"testing"

	"planeduel/internal/game"
)

// 亮牌（结束后显示对方布阵）相关用例。
// 关键约束有两条：
//   1. 对局进行中，任何一条 room 消息都不能带 opp_planes —— 否则等于开挂；
//   2. 结束（打赢/超时/掉线/对手退出）后，给出的必须是对手真实的布阵。

// roomMsgs 取出某个连接收到的所有 room 消息（原始 JSON，方便检查字段是否存在）。
func roomMsgs(c *capture) []map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]map[string]any, 0, len(c.msgs))
	for _, m := range c.msgs {
		if m["t"] == "room" {
			out = append(out, m)
		}
	}
	return out
}

func hasKey(m map[string]any, key string) bool {
	_, ok := m[key]
	return ok
}

// 对局进行中，双方的每一条 room 消息都不能带 opp_planes。
func TestRevealHiddenDuringPlay(t *testing.T) {
	h := newTestHub(t)
	a, capA := join(h, "甲")
	b, capB := join(h, "乙")

	doSend(h, a, map[string]any{"t": "invite", "to": "乙"})
	inv, _ := capB.lastOf("invite")
	doSend(h, b, map[string]any{"t": "invite.reply", "id": inv["id"].(string), "accept": true})
	beginPlaying(t, h, a, b)

	// 打几发（含连击规则下同一人连打的情况），确认过程中始终不泄露
	for i := 0; i < 8; i++ {
		v := asRoom(t, mustRoom(t, capA))
		if v.Finished {
			break
		}
		cell := game.NewCell(i/10, i%10).Name()
		client := a
		if v.Turn == 1 {
			client = b
		}
		doSend(h, client, map[string]any{"t": "shot", "cell": cell})
	}

	for _, cap := range []*capture{capA, capB} {
		for _, m := range roomMsgs(cap) {
			raw, _ := m["room"].(map[string]any)
			if raw == nil {
				t.Fatal("room 消息格式异常")
			}
			if hasKey(raw, "opp_planes") {
				t.Fatal("对局还没结束就下发了对方布阵（严重泄露）")
			}
		}
	}
}

func mustRoom(t *testing.T, c *capture) map[string]any {
	t.Helper()
	m, ok := c.lastOf("room")
	if !ok {
		t.Fatal("没有收到房间消息")
	}
	return m
}

// 打完一局：双方的 opp_planes 必须正好是对手的布阵（格子集合完全一致）。
func TestRevealAfterFinish(t *testing.T) {
	h := newTestHub(t)
	a, capA := join(h, "甲")
	b, capB := join(h, "乙")

	doSend(h, a, map[string]any{"t": "invite", "to": "乙"})
	inv, _ := capB.lastOf("invite")
	doSend(h, b, map[string]any{"t": "invite.reply", "id": inv["id"].(string), "accept": true})
	beginPlaying(t, h, a, b)

	// 开局时各自看到的「我的布阵」就是对方的正确答案
	ownA := asRoom(t, mustRoom(t, capA)).MyCells
	ownB := asRoom(t, mustRoom(t, capB)).MyCells
	if len(ownA) != 30 || len(ownB) != 30 {
		t.Fatalf("布阵格数异常: %d / %d", len(ownA), len(ownB))
	}

	clients := [2]*Client{a, b}
	cursor := [2]int{}
	var finalA, finalB roomView

	for guard := 0; guard < 260; guard++ {
		v := asRoom(t, mustRoom(t, capA))
		if v.Finished || v.State == "done" {
			finalA = asRoom(t, mustRoom(t, capA))
			finalB = asRoom(t, mustRoom(t, capB))
			break
		}
		turn := v.Turn
		if turn != 0 && turn != 1 {
			t.Fatalf("轮次异常: %d", turn)
		}
		if cursor[turn] >= 100 {
			t.Fatalf("玩家 %d 已无格可打但没结束", turn)
		}
		cell := game.NewCell(cursor[turn]/10, cursor[turn]%10).Name()
		cursor[turn]++
		doSend(h, clients[turn], map[string]any{"t": "shot", "cell": cell})
	}
	if finalA.State != "done" {
		t.Fatal("对局没有结束")
	}

	if len(finalA.OppPlanes) != 3 || len(finalB.OppPlanes) != 3 {
		t.Fatalf("结束后应亮出 3 架飞机: %d / %d", len(finalA.OppPlanes), len(finalB.OppPlanes))
	}
	// 前端按这个字段名取数据，名字写错了不会报错、只会永远不亮牌
	for _, cap := range []*capture{capA, capB} {
		m := mustRoom(t, cap)
		raw, _ := m["room"].(map[string]any)
		if list, ok := raw["opp_planes"].([]any); !ok || len(list) != 3 {
			t.Fatalf("结束消息里应带 opp_planes（3 架），实际 %v", raw["opp_planes"])
		}
	}
	assertCells(t, "甲看到的对手布阵", finalA.OppPlanes, ownB)
	assertCells(t, "乙看到的对手布阵", finalB.OppPlanes, ownA)

	// 亮牌也要带上机头，前端才能画圆点
	for _, v := range []roomView{finalA, finalB} {
		for _, p := range v.OppPlanes {
			ok := false
			for _, c := range p.Cells {
				if c == p.Head {
					ok = true
				}
			}
			if !ok {
				t.Fatalf("机头 %s 不在机身格子里", p.Head)
			}
		}
	}
}

// assertCells 比较「一组飞机」与「一组格子」是否完全一致。
func assertCells(t *testing.T, name string, planes []planeView, want []string) {
	t.Helper()
	got := make(map[string]int, 30)
	for _, p := range planes {
		for _, c := range p.Cells {
			got[c]++
		}
	}
	if len(got) != len(want) {
		t.Fatalf("%s：格数不一致 got=%d want=%d", name, len(got), len(want))
	}
	for _, c := range want {
		if got[c] != 1 {
			t.Fatalf("%s：格子 %s 对不上（got=%d）", name, c, got[c])
		}
	}
}

// 对手中途退出：留下的那一方也要立刻看到对方的布阵。
func TestRevealWhenOpponentLeaves(t *testing.T) {
	h := newTestHub(t)
	a, capA := join(h, "甲")
	b, capB := join(h, "乙")

	doSend(h, a, map[string]any{"t": "invite", "to": "乙"})
	inv, _ := capB.lastOf("invite")
	doSend(h, b, map[string]any{"t": "invite.reply", "id": inv["id"].(string), "accept": true})
	beginPlaying(t, h, a, b)

	ownA := asRoom(t, mustRoom(t, capA)).MyCells

	// 甲打一发，然后直接退出
	doSend(h, a, map[string]any{"t": "shot", "cell": game.NewCell(0, 0).Name()})
	doSend(h, a, map[string]any{"t": "room.leave"})

	got := asRoom(t, mustRoom(t, capB))
	if got.State != "done" {
		t.Fatalf("对手退出后应结束，实际 %q", got.State)
	}
	if got.Reason != "leave" {
		t.Fatalf("结束原因应为 leave，实际 %q", got.Reason)
	}
	if len(got.OppPlanes) != 3 {
		t.Fatalf("对手退出后应亮出 3 架飞机，实际 %d", len(got.OppPlanes))
	}
	assertCells(t, "乙看到的对手布阵", got.OppPlanes, ownA)
}

// 练习局：过程中不亮牌，打完才亮出陪练的布阵。
func TestSoloRevealAfterFinish(t *testing.T) {
	store := NewSoloStore(7)
	solo, err := store.New(game.DefaultRules(), "我")
	if err != nil {
		t.Fatal(err)
	}

	seenMid := false
	for i := 0; i < 100; i++ {
		v, err := solo.Fire(game.NewCell(i/10, i%10))
		if err != nil {
			t.Fatalf("第 %d 发失败: %v", i+1, err)
		}
		if !v.Finished {
			if len(v.EnemyPlanes) != 0 {
				t.Fatal("练习局没结束就亮牌了")
			}
			seenMid = true
			continue
		}
		if len(v.EnemyPlanes) != 3 {
			t.Fatalf("练习局结束后应亮出 3 架飞机，实际 %d", len(v.EnemyPlanes))
		}
		raw, _ := json.Marshal(v)
		var obj map[string]any
		if err := json.Unmarshal(raw, &obj); err != nil {
			t.Fatalf("练习局视图序列化失败: %v", err)
		}
		if _, ok := obj["enemy_planes"]; !ok {
			t.Fatal("练习局结束消息里应带 enemy_planes 字段（前端按这个名字取）")
		}
		cells := 0
		for _, p := range v.EnemyPlanes {
			cells += len(p.Cells)
		}
		if cells != 30 {
			t.Fatalf("陪练布阵应为 30 格，实际 %d", cells)
		}
		if !seenMid {
			t.Fatal("用例没有覆盖到进行中的状态")
		}
		return
	}
	t.Fatal("练习局没有在 100 发内结束")
}
