package main

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"net"
	"strings"
	"testing"
)

func TestCommands(t *testing.T) {
	for _, s := range []string{"status", "on", "off", "mode always", "mode orca", "mode system", "mute 1h", "unmute", "mode system 120", "mode orca 1", "mode never", "mute tomorrow-08:00"} {
		if !command.MatchString(s) {
			t.Errorf("rejected %q", s)
		}
	}
	for _, s := range []string{"mode system 121", "mode orca 0", "mode always 1", "mute 0m", "status\noff", "--install", "--bridge", "--uninstall", "status extra", ""} {
		if command.MatchString(s) {
			t.Errorf("accepted %q", s)
		}
	}
}
func TestRoundTrip(t *testing.T) {
	client, server := net.Pipe()
	input := make(chan string, 1)
	input <- `{"ok":true,"message":"Notify Bridge\n已静音"}`
	var out bytes.Buffer
	done := make(chan error, 1)
	go func() { done <- relay(server, input, &out) }()
	got, err := request(client, "mute 1h")
	if err != nil || !got.OK || got.Message != "Notify Bridge\n已静音" {
		t.Fatal(got, err)
	}
	if err = <-done; err != nil || out.String() != "mute 1h\n" {
		t.Fatal(err, out.String())
	}
}
func TestInvalidFrames(t *testing.T) {
	for _, s := range []string{"status", strings.Repeat("x", maxFrame) + "\n"} {
		if _, err := frame(bufio.NewReader(strings.NewReader(s))); err == nil {
			t.Fatal("frame accepted")
		}
	}
	for _, s := range []string{`{}`, `{"ok":true,"message":"\u001b[1m"}`, `x`} {
		if _, err := parse(s); err == nil {
			t.Fatal("response accepted")
		}
	}
	client, server := net.Pipe()
	defer client.Close()
	go fmt.Fprintln(client, "--install")
	var out bytes.Buffer
	if err := relay(server, nil, &out); err != nil || out.Len() != 0 {
		t.Fatal(err, out.String())
	}
}
func TestWorkerEOF(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	go fmt.Fprintln(client, "status")
	input := make(chan string)
	close(input)
	if err := relay(server, input, io.Discard); err != io.EOF {
		t.Fatal(err)
	}
}
func TestUserPath(t *testing.T) {
	dir := `C:\Users\甲 乙\OrcaNotifyBridge`
	for _, p := range []string{"", `%USERPROFILE%\bin;C:\a;;`, dir + "-other"} {
		added, found := updatePath(p, dir, false)
		if found {
			t.Fatal("unexpected match")
		}
		same, found := updatePath(added, dir, false)
		if !found || same != added {
			t.Fatal("duplicated")
		}
		back, found := updatePath(same, dir, true)
		if !found || back != p {
			t.Fatal(back, p)
		}
	}
	p := `C:\a;"` + strings.ToLower(dir) + `\";C:\b`
	if back, found := updatePath(p, dir, true); !found || back != `C:\a;C:\b` {
		t.Fatal(back)
	}
}
