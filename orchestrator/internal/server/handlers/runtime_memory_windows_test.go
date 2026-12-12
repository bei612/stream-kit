package handlers

import "testing"

func TestWindowsHostMemory(t *testing.T) {
	m := readHostMemory()
	if m == nil || m.Limit == 0 || m.Committed == 0 || m.Available > m.Limit {
		t.Fatalf("unexpected memory counters: %+v", m)
	}
	t.Logf("commit=%d limit=%d available=%d", m.Committed, m.Limit, m.Available)
}
