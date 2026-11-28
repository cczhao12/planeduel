package app

import (
	"strings"
	"testing"
)

// chatRoom 建一间已开局的房，并让一个旁观者进来。
// 返回：甲/乙两个座位、观战者丙，以及三边的消息捕获。
func chatRoom(t *testing.T) (*Hub, *Client, *capture, *Client, *capture, *Client, *capture) {
	t.Helper()
	h := newTestHub(t)
	a, capA := join(h, "甲")
	b, capB := join(h, "乙")

	doSend(h, a, map[string]any{"t": "invite", "to": "乙"})
	inv, ok := capB.lastOf("invite")
	if !ok {
		t.Fatal("乙没有收到邀请")
	}
	doSend(h, b, map[string]any{"t": "invite.reply", "id": inv["id"].(string), "accept": true})
	beginPlaying(t, h, a, b)

	code := asRoom(t, mustRoom(t, capA)).Code
	c, capC := join(h, "丙")
	doSend(h, c, map[string]any{"t": "room.join", "code": code})
	if _, ok := capC.lastOf("spectate"); !ok {
		t.Fatal("丙应该进入观战")
	}
	return h, a, capA, b, capB, c, capC
}

func lastChat(t *testing.T, cap *capture) map[string]any {
	t.Helper()
	m, ok := cap.lastOf("chat")
	if !ok {
		t.Fatal("没有收到聊天消息")
	}
	return m
}

// 玩家发言：对手和观战者都要收到，且 by 身份由服务端算。
func TestChatPlayerToPlayerAndSpectator(t *testing.T) {
	h, a, _, _, capB, _, capC := chatRoom(t)

	doSend(h, a, map[string]any{"t": "chat", "text": "  你好，开一局？  "})

	mb := lastChat(t, capB)
	if mb["text"] != "你好，开一局？" {
		t.Fatalf("应去掉首尾空格，实际 %q", mb["text"])
	}
	if mb["name"] != "甲" {
		t.Fatalf("名字应由服务端填，实际 %v", mb["name"])
	}
	if by, _ := mb["by"].(float64); by != 0 {
		t.Fatalf("甲应坐在 0 号位，实际 by=%v", mb["by"])
	}
	if _, ok := mb["at"]; !ok {
		t.Fatal("应带时间戳（前端排序/显示用）")
	}

	mc := lastChat(t, capC)
	if mc["text"] != "你好，开一局？" {
		t.Fatalf("观战者也应收到，实际 %q", mc["text"])
	}
}

// 观战者能发：by=-1，标识成观战身份。
func TestChatSpectatorCanSend(t *testing.T) {
	h, _, capA, _, capB, c, capC := chatRoom(t)

	doSend(h, c, map[string]any{"t": "chat", "text": "这步有点险"})

	for name, cap := range map[string]*capture{"甲": capA, "乙": capB, "丙自己": capC} {
		m := lastChat(t, cap)
		if m["text"] != "这步有点险" {
			t.Fatalf("%s 收到的内容不对：%v", name, m["text"])
		}
		if by, _ := m["by"].(float64); by != -1 {
			t.Fatalf("%s 收到的 by 应为 -1（观战），实际 %v", name, m["by"])
		}
		if m["name"] != "丙" {
			t.Fatalf("%s 收到的名字不对：%v", name, m["name"])
		}
	}
}

// 超长消息截断到 120 字，空消息直接丢弃。
func TestChatTruncatesAndDropsEmpty(t *testing.T) {
	h, a, _, _, capB, _, _ := chatRoom(t)

	long := strings.Repeat("飞", 300)
	doSend(h, a, map[string]any{"t": "chat", "text": long})
	got, _ := lastChat(t, capB)["text"].(string)
	if n := len([]rune(got)); n != chatMaxRunes {
		t.Fatalf("应截断到 %d 字，实际 %d", chatMaxRunes, n)
	}

	before := capB.countOf("chat")
	doSend(h, a, map[string]any{"t": "chat", "text": "   "})
	if after := capB.countOf("chat"); after != before {
		t.Fatalf("空白消息不应广播：%d → %d", before, after)
	}
}

// 限频：一个窗口内第 6 条要报错，并且不再广播。
func TestChatRateLimit(t *testing.T) {
	h, a, capA, _, capB, _, _ := chatRoom(t)

	for i := 0; i < chatBurst; i++ {
		doSend(h, a, map[string]any{"t": "chat", "text": "刷屏测试"})
	}
	if n := capB.countOf("chat"); n != chatBurst {
		t.Fatalf("前 %d 条都应收到，实际 %d", chatBurst, n)
	}

	doSend(h, a, map[string]any{"t": "chat", "text": "第六条"})
	if n := capB.countOf("chat"); n != chatBurst {
		t.Fatalf("被限频的消息不应广播，实际收到 %d 条", n)
	}
	m, ok := capA.lastOf("error")
	if !ok {
		t.Fatal("发言者应收到限频提示")
	}
	if msg, _ := m["msg"].(string); !strings.Contains(msg, "太快") {
		t.Fatalf("限频提示不对：%v", msg)
	}
}

// 不在对局/观战里不能发言。
func TestChatRequiresRoom(t *testing.T) {
	h := newTestHub(t)
	d, capD := join(h, "丁")

	doSend(h, d, map[string]any{"t": "chat", "text": "有人吗"})
	m, ok := capD.lastOf("error")
	if !ok {
		t.Fatal("应该收到错误提示")
	}
	if msg, _ := m["msg"].(string); !strings.Contains(msg, "先进入对局") {
		t.Fatalf("错误提示不对：%v", msg)
	}
	if capD.countOf("chat") != 0 {
		t.Fatal("不应该有任何聊天广播")
	}
}
