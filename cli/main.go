// orca-notify uses the same binary as a one-shot client and a private worker child.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"regexp"
	"strings"
	"time"
)

const version = "0.9.0"
const maxFrame = 2048

var command = regexp.MustCompile(`^(status|on|off|unmute|mode (always|never|(orca|system)( ([1-9][0-9]?|1[01][0-9]|120))?)|mute ([1-9][0-9]{0,3}[mh]|tomorrow-08:00))$`)
var invalid = errors.New("请求无效或控制工具版本不匹配")

const usage = `用法  orca-notify status | on | off | unmute
      orca-notify mode always | never | orca [分钟] | system [分钟]
      orca-notify mute 30m | 1h | 2h | tomorrow-08:00
计时策略支持 1–120 分钟，临时静音最长 7 天。`

type result struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

func frame(r *bufio.Reader) (string, error) {
	line, err := r.ReadSlice('\n')
	if err != nil || len(line) > maxFrame {
		return "", invalid
	}
	return string(line[:len(line)-1]), nil
}

func parse(s string) (result, error) {
	var v result
	if json.Unmarshal([]byte(s), &v) != nil || v.Message == "" || strings.IndexFunc(v.Message, func(c rune) bool { return c != '\n' && (c < 32 || c >= 127 && c <= 159) }) >= 0 {
		return result{}, invalid
	}
	return v, nil
}

// One request at a time. A lost worker response ends the session rather than
// allowing a delayed reply to be delivered to another caller.
func relay(c net.Conn, input <-chan string, out io.Writer) error {
	defer c.Close()
	c.SetDeadline(time.Now().Add(2 * time.Second))
	s, err := frame(bufio.NewReader(c))
	if err != nil || !command.MatchString(s) {
		return nil
	}
	if _, err = fmt.Fprintln(out, s); err != nil {
		return err
	}
	select {
	case line, ok := <-input:
		if !ok {
			return io.EOF
		}
		if _, err = parse(line); err != nil {
			return err
		}
		c.SetWriteDeadline(time.Now().Add(time.Second))
		fmt.Fprintln(c, line)
		return nil
	case <-time.After(8 * time.Second):
		return invalid
	}
}

func serve(l net.Listener, in io.Reader, out io.Writer) error {
	defer l.Close()
	lines := make(chan string)
	go func() {
		defer close(lines)
		defer l.Close()
		scanner := bufio.NewScanner(in)
		scanner.Buffer(make([]byte, maxFrame), maxFrame)
		for scanner.Scan() {
			lines <- scanner.Text()
		}
	}()
	if _, err := fmt.Fprintln(out, "ready"); err != nil {
		return err
	}
	for {
		c, err := l.Accept()
		if err != nil {
			return err
		}
		if err = relay(c, lines, out); err != nil {
			return err
		}
	}
}

func request(c net.Conn, s string) (result, error) {
	defer c.Close()
	c.SetDeadline(time.Now().Add(10 * time.Second))
	if _, err := fmt.Fprintln(c, s); err != nil {
		return result{}, err
	}
	line, err := frame(bufio.NewReader(c))
	if err != nil {
		return result{}, err
	}
	return parse(line)
}

func execute(args []string) int {
	s := strings.Join(args, " ")
	switch s {
	case "--version":
		fmt.Println(version)
		return 0
	case "--help", "help", "-h":
		fmt.Println(usage)
		return 0
	case "--install", "--uninstall", "--installed":
		if err := manage(s); err != nil {
			fmt.Fprintln(os.Stderr, "控制工具安装状态异常，请检查当前用户的安装目录和 PATH。")
			return 1
		}
		return 0
	case "--bridge":
		l, err := listen()
		if err != nil {
			return 1
		}
		if serve(l, os.Stdin, os.Stdout) != nil {
			return 1
		}
		return 0
	}
	if !command.MatchString(s) {
		fmt.Fprintln(os.Stderr, usage)
		return 2
	}
	conn, err := dial()
	if err != nil {
		fmt.Fprintln(os.Stderr, "无法连接。请在 Windows 本机打开 Orca，在 Notify Bridge 的规则页启用并检查本机控制。")
		return 1
	}
	r, err := request(conn, s)
	if err != nil {
		fmt.Fprintln(os.Stderr, "未收到确认，请用 orca-notify status 核对状态。")
		return 1
	}
	fmt.Println(r.Message)
	if !r.OK {
		return 1
	}
	return 0
}

func main() { os.Exit(execute(os.Args[1:])) }
