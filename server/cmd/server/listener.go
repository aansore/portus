package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"strings"
	"sync"
	"time"
)

func resolveListenPorts(port string, inDocker bool) []string {
	p := strings.TrimSpace(port)
	if p == "" {
		p = "8080"
	}
	ports := []string{p}
	if inDocker && p != "8080" {
		ports = append(ports, "8080")
	}
	return ports
}

type multiListener struct {
	listeners []net.Listener
	connCh    chan net.Conn
	done      chan struct{}
	closeOnce sync.Once
	wg        sync.WaitGroup
}

func buildMultiListener(ctx context.Context, ports []string) (*multiListener, []string, error) {
	if len(ports) == 0 {
		ports = []string{"8080"}
	}

	listeners := make([]net.Listener, 0, len(ports)*2)
	addrs := make([]string, 0, len(ports)*2)
	cleanup := func() {
		for _, l := range listeners {
			_ = l.Close()
		}
	}

	for _, rawPort := range ports {
		p := strings.TrimSpace(rawPort)
		if p == "" {
			continue
		}

		ln4, err := net.Listen("tcp4", net.JoinHostPort("0.0.0.0", p))
		if err != nil {
			cleanup()
			return nil, nil, fmt.Errorf("listen tcp4 0.0.0.0:%s: %w", p, err)
		}
		listeners = append(listeners, ln4)
		addrs = append(addrs, ln4.Addr().String())

		// If caller passed "0" in tests, reuse the bound IPv4 port for IPv6 if desired, or bind [::]:p.
		lc := net.ListenConfig{Control: v6OnlyControl}
		ln6, err := lc.Listen(ctx, "tcp6", net.JoinHostPort("::", p))
		if err != nil {
			log.Printf("note: ipv6 listener on [::]:%s unavailable (%v); continuing with IPv4", p, err)
		} else {
			listeners = append(listeners, ln6)
			addrs = append(addrs, ln6.Addr().String())
		}
	}

	if len(listeners) == 0 {
		return nil, nil, errors.New("no valid listen ports configured")
	}

	return newMultiListener(listeners), addrs, nil
}

func newMultiListener(listeners []net.Listener) *multiListener {
	ml := &multiListener{
		listeners: listeners,
		connCh:    make(chan net.Conn, 32),
		done:      make(chan struct{}),
	}

	for _, ln := range listeners {
		ml.wg.Add(1)
		go func(l net.Listener) {
			defer ml.wg.Done()
			for {
				conn, err := l.Accept()
				if err != nil {
					if errors.Is(err, net.ErrClosed) {
						return
					}
					select {
					case <-ml.done:
						return
					default:
						time.Sleep(10 * time.Millisecond)
						continue
					}
				}
				select {
				case ml.connCh <- conn:
				case <-ml.done:
					_ = conn.Close()
					return
				}
			}
		}(ln)
	}

	return ml
}

func (ml *multiListener) Listeners() []net.Listener {
	out := make([]net.Listener, len(ml.listeners))
	copy(out, ml.listeners)
	return out
}

func (ml *multiListener) Accept() (net.Conn, error) {
	select {
	case conn := <-ml.connCh:
		return conn, nil
	case <-ml.done:
		return nil, net.ErrClosed
	}
}

func (ml *multiListener) Close() error {
	var firstErr error
	ml.closeOnce.Do(func() {
		close(ml.done)
		for _, l := range ml.listeners {
			if err := l.Close(); err != nil && firstErr == nil {
				firstErr = err
			}
		}
		ml.wg.Wait()
		for {
			select {
			case conn := <-ml.connCh:
				_ = conn.Close()
			default:
				return
			}
		}
	})
	return firstErr
}

func (ml *multiListener) Addr() net.Addr {
	if len(ml.listeners) > 0 {
		return ml.listeners[0].Addr()
	}
	return &net.TCPAddr{}
}
