package main

import (
	"bytes"
	"io"
	"testing"
	"time"
)

// Only run on a Windows test account with desktop control disabled.
func TestLocalPipe(t *testing.T) {
	l, err := listen()
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if duplicate, err := listen(); err == nil {
		duplicate.Close()
		t.Fatal("second listener accepted")
	}
	workerIn, reply := io.Pipe()
	defer reply.Close()
	commands, workerOut := io.Pipe()
	defer commands.Close()
	done := make(chan error, 1)
	go func() { done <- serve(l, workerIn, workerOut) }()
	readLine := func(want string) {
		t.Helper()
		buf := make([]byte, len(want))
		if _, err := io.ReadFull(commands, buf); err != nil || !bytes.Equal(buf, []byte(want)) {
			t.Fatal(string(buf), err)
		}
	}
	readLine("ready\n")
	for _, cmd := range []string{"status", "mute 1h", "unmute"} {
		c, err := dial()
		if err != nil {
			t.Fatal(err)
		}
		resultCh := make(chan result, 1)
		go func() { r, _ := request(c, cmd); resultCh <- r }()
		readLine(cmd + "\n")
		if _, err = io.WriteString(reply, "{\"ok\":true,\"message\":\"已确认\"}\n"); err != nil {
			t.Fatal(err)
		}
		if r := <-resultCh; !r.OK || r.Message != "已确认" {
			t.Fatal(r)
		}
	}
	reply.Close()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("listener survived worker exit")
	}
}
