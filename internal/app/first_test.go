package app

import "testing"

// 双方都就绪后，先手应该是随机的，而不是固定邀请方（0 号位）。
// 同时确认 room.turn 与内部 Match 的先手一致（前端就靠它显示骰子结果）。
func TestFirstPlayerIsRandom(t *testing.T) {
	seen := map[int]int{}
	for i := 0; i < 40; i++ {
		h := newTestHub(t)
		h.diceFn = randomDice // 这一例要真的随机
		a, capA := join(h, "甲")
		b, capB := join(h, "乙")

		doSend(h, a, map[string]any{"t": "invite", "to": "乙"})
		inv, ok := capB.lastOf("invite")
		if !ok {
			t.Fatal("乙没有收到邀请")
		}
		doSend(h, b, map[string]any{"t": "invite.reply", "id": inv["id"].(string), "accept": true})
		beginPlaying(t, h, a, b)

		v := asRoom(t, mustRoom(t, capA))
		if v.State != "playing" {
			t.Fatalf("应该已经开局，实际 %s", v.State)
		}
		if v.Turn != 0 && v.Turn != 1 {
			t.Fatalf("先手只能是 0 或 1，实际 %d", v.Turn)
		}
		if v.MyDice < 1 || v.MyDice > 6 || v.OppDice < 1 || v.OppDice > 6 {
			t.Fatalf("骰子点数应在 1~6，实际 我方=%d 对方=%d", v.MyDice, v.OppDice)
		}
		if v.MyDice == v.OppDice {
			t.Fatalf("平局应在服务端重掷，实际都是 %d", v.MyDice)
		}
		// 点数大的一方先手（v.Me 是视角：0 或 1）
		iAmFirst := v.Turn == v.Me
		iRolledHigher := v.MyDice > v.OppDice
		if iAmFirst != iRolledHigher {
			t.Fatalf("先手应该是点数大的一方：turn=%d me=%d 我方=%d 对方=%d",
				v.Turn, v.Me, v.MyDice, v.OppDice)
		}
		seen[v.Turn]++
	}
	if seen[0] == 0 || seen[1] == 0 {
		t.Fatalf("先手应该随机，40 局分布却是 %v", seen)
	}
}
