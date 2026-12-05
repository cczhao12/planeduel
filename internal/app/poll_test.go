package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// pollHTTP 走一遍 GET /api/poll，返回解析后的帧。
func pollHTTP(t *testing.T, s *Server, tok string) []map[string]any {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/poll", nil)
	req.Header.Set("X-Session", tok)
	rec := httptest.NewRecorder()
	s.Channeled("port").ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("poll 应 200，实际 %d：%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Events []json.RawMessage `json:"events"`
		Closed bool              `json:"closed"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("poll 响应解析失败: %v（%s）", err, rec.Body.String())
	}
	return decodeFrames(t, resp.Events)
}

func postWSMsg(t *testing.T, s *Server, tok, body string) int {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/wsmsg", strings.NewReader(body))
	req.Header.Set("X-Session", tok)
	rec := httptest.NewRecorder()
	s.Channeled("port").ServeHTTP(rec, req)
	return rec.Code
}

func decodeFrames(t *testing.T, raw []json.RawMessage) []map[string]any {
	t.Helper()
	out := make([]map[string]any, 0, len(raw))
	for _, b := range raw {
		var m map[string]any
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatalf("帧不是单行 JSON: %v（%s）", err, string(b))
		}
		out = append(out, m)
	}
	return out
}

func hasFrame(frames []map[string]any, typ string) bool {
	for _, f := range frames {
		if f["t"] == typ {
			return true
		}
	}
	return false
}

func takeFrames(t *testing.T, c *Client) []map[string]any {
	t.Helper()
	raw, _ := c.take()
	out := make([]json.RawMessage, 0, len(raw))
	for _, b := range raw {
		out = append(out, json.RawMessage(b))
	}
	return decodeFrames(t, out)
}

// 长轮询：连上先拿到 welcome + players；上行走 REST，pong 从下一轮 poll 回来。
func TestPollWelcomeAndRESTPing(t *testing.T) {
	s := newTestServer(t)
	sess, err := s.sessions.Create("轮询甲")
	if err != nil {
		t.Fatal(err)
	}

	frames := pollHTTP(t, s, sess.Token)
	if !hasFrame(frames, "welcome") || !hasFrame(frames, "players") {
		t.Fatalf("首轮 poll 应有 welcome + players，实际 %+v", frames)
	}

	if code := postWSMsg(t, s, sess.Token, `{"t":"ping"}`); code != http.StatusNoContent {
		t.Fatalf("wsmsg 应 204，实际 %d", code)
	}
	frames = pollHTTP(t, s, sess.Token)
	if !hasFrame(frames, "pong") {
		t.Fatalf("ping 之后应收到 pong，实际 %+v", frames)
	}
}

// 长轮询客户端和 WS 客户端在同一间房里能互相收到对方动作。
func TestPollAndWSShareRoom(t *testing.T) {
	h := newTestHub(t)
	a := h.clientFor("tok-a", &Session{Nick: "甲"}, false)
	takeFrames(t, a) // 清掉 welcome/players

	b, _ := join(h, "乙")
	b.Token = "tok-b"

	doSend(h, a, map[string]any{"t": "room.create"})
	created := takeFrames(t, a)
	v := asRoom(t, map[string]any{"room": frameOf(t, created, "room")["room"]})
	doSend(h, b, map[string]any{"t": "room.join", "code": v.Code})
	takeFrames(t, a)

	beginPlaying(t, h, a, b)
	takeFrames(t, a)

	// 甲（先手）打一发 → 乙收到；乙回打 → 甲的长轮询队列里应出现 room
	doSend(h, a, map[string]any{"t": "shot", "cell": "A1"})
	if !hasFrame(takeFrames(t, a), "room") {
		t.Fatal("自己出手后也应收到房间快照")
	}
	doSend(h, b, map[string]any{"t": "shot", "cell": "J10"})
	frames := takeFrames(t, a)
	rm := frameOf(t, frames, "room")
	if rm == nil {
		t.Fatalf("对手出手后长轮询应收到 room，实际 %+v", frames)
	}
	view := asRoom(t, map[string]any{"room": rm["room"]})
	if len(view.EnemyMarks) != 1 {
		t.Fatalf("应看到对手那一发的标记，实际 %d", len(view.EnemyMarks))
	}
}

// 同名连接：长轮询会接管原来的 WS 连接（同一个 token 刷新/换通道）。
func TestPollTakesOverSameNick(t *testing.T) {
	h := newTestHub(t)
	old, _ := join(h, "甲")
	old.Token = "tok-a"

	cl := h.clientFor("tok-a", &Session{Nick: "甲"}, false)
	if got := h.clients["甲"]; got != cl {
		t.Fatal("长轮询应接管同名连接")
	}
	if cl.Token != "tok-a" {
		t.Fatalf("token 不对: %s", cl.Token)
	}
}

// 断开的长轮询：等待中的 poll 立刻返回 closed，让前端停下自动重连。
func TestPollClosedWakesWaiter(t *testing.T) {
	h := newTestHub(t)
	cl := h.clientFor("tok-x", &Session{Nick: "丙"}, false)
	takeFrames(t, cl)
	cl.closePoll()
	_, closed := cl.waitFrames(t.Context(), pollMaxWait)
	if !closed {
		t.Fatal("已关闭的连接应立即返回 closed")
	}
}

func frameOf(t *testing.T, frames []map[string]any, typ string) map[string]any {
	t.Helper()
	for _, f := range frames {
		if f["t"] == typ {
			return f
		}
	}
	return nil
}

// 残留的 evWake 信号不能让 poll 立刻返回空轮——必须继续 hold 到超时。
func TestPollStaleWakeKeepsWaiting(t *testing.T) {
	h := newTestHub(t)
	cl := h.clientFor("tok-stale", &Session{Nick: "丁"}, false)
	takeFrames(t, cl) // 清空队列（push 留下的信号正是要复现的"残留"）

	start := time.Now()
	frames, closed := cl.waitFrames(t.Context(), 300*time.Millisecond)
	elapsed := time.Since(start)

	if len(frames) != 0 || closed {
		t.Fatalf("不该有帧/关闭：frames=%d closed=%v", len(frames), closed)
	}
	if elapsed < 250*time.Millisecond {
		t.Fatalf("残留信号导致空轮立即返回：%v", elapsed)
	}
}

// 刷新后第一次 poll（fresh=1）必须拿到 welcome + room，直接回到当前对局。
func TestPollFreshReattachPushesRoom(t *testing.T) {
	h := newTestHub(t)
	a := h.clientFor("tok-a", &Session{Nick: "甲"}, false)
	takeFrames(t, a)

	b, _ := join(h, "乙")
	doSend(h, a, map[string]any{"t": "room.create"})
	created := takeFrames(t, a)
	v := asRoom(t, map[string]any{"room": frameOf(t, created, "room")["room"]})
	doSend(h, b, map[string]any{"t": "room.join", "code": v.Code})
	beginPlaying(t, h, a, b)
	takeFrames(t, a)

	// 模拟浏览器刷新：同一个 token，新连接 + fresh
	a2 := h.clientFor("tok-a", &Session{Nick: "甲"}, true)
	if a2 == a {
		t.Fatal("fresh 应新建连接，而不是复用旧的")
	}
	frames := takeFrames(t, a2)
	if !hasFrame(frames, "welcome") {
		t.Fatalf("应重推 welcome，实际 %+v", frames)
	}
	if frameOf(t, frames, "room") == nil {
		t.Fatalf("应重推 room（刷新后能直接回到对局），实际 %+v", frames)
	}
}

// 静默超过 idleLimit 的长轮询连接必须被清扫（不能只靠"别人的请求"触发）。
func TestReapStaleRemovesSilentPoll(t *testing.T) {
	h := newTestHub(t)
	cl := h.clientFor("tok-reap", &Session{Nick: "戊"}, false)
	takeFrames(t, cl)

	h.mu.Lock()
	cl.lastSeen = time.Now().Add(-2 * idleLimit)
	h.mu.Unlock()

	h.reapStale()

	h.mu.Lock()
	_, still := h.clients["戊"]
	h.mu.Unlock()
	if still {
		t.Fatal("静默超过 idleLimit 的长轮询连接应被回收")
	}
}
