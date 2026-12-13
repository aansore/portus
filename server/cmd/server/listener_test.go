package main

import (
	"io"
	"net"
	"net/http"
	"reflect"
	"testing"
	"time"

	"github.com/gofiber/fiber/v2"
)

func TestResolveListenPorts(t *testing.T) {
	if got := resolveListenPorts("8080", true); !reflect.DeepEqual(got, []string{"8080"}) {
		t.Fatalf("resolveListenPorts(8080, true) = %v, want [8080]", got)
	}
	if got := resolveListenPorts("18080", true); !reflect.DeepEqual(got, []string{"18080", "8080"}) {
		t.Fatalf("resolveListenPorts(18080, true) = %v, want [18080 8080]", got)
	}
	if got := resolveListenPorts("18080", false); !reflect.DeepEqual(got, []string{"18080"}) {
		t.Fatalf("resolveListenPorts(18080, false) = %v, want [18080]", got)
	}
	if got := resolveListenPorts("", false); !reflect.DeepEqual(got, []string{"8080"}) {
		t.Fatalf("resolveListenPorts('', false) = %v, want [8080]", got)
	}
}

func TestMultiListenerServesMultiplePorts(t *testing.T) {
	ml, addrs, err := buildMultiListener(t.Context(), []string{"0", "0"})
	if err != nil {
		t.Fatalf("buildMultiListener: %v", err)
	}
	if len(addrs) < 2 {
		t.Fatalf("expected at least 2 bound listeners, got %v", addrs)
	}

	app := fiber.New(fiber.Config{DisableStartupMessage: true})
	app.Get("/ping", func(c *fiber.Ctx) error {
		return c.SendString("pong")
	})

	errCh := make(chan error, 1)
	go func() {
		errCh <- app.Listener(ml)
	}()

	// Collect IPv4 listeners (the first two or all tcp4 listeners)
	var tcp4Addrs []string
	for _, ln := range ml.Listeners() {
		if addr, ok := ln.Addr().(*net.TCPAddr); ok && addr.IP.To4() != nil {
			tcp4Addrs = append(tcp4Addrs, addr.String())
		}
	}
	if len(tcp4Addrs) != 2 {
		t.Fatalf("expected 2 IPv4 listeners, got %v", tcp4Addrs)
	}

	client := &http.Client{Timeout: 3 * time.Second}
	for _, bound := range tcp4Addrs {
		var resp *http.Response
		var reqErr error
		for i := 0; i < 20; i++ {
			resp, reqErr = client.Get("http://" + bound + "/ping")
			if reqErr == nil {
				break
			}
			time.Sleep(15 * time.Millisecond)
		}
		if reqErr != nil {
			t.Fatalf("GET http://%s/ping failed: %v", bound, reqErr)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK || string(body) != "pong" {
			t.Fatalf("unexpected response from %s: %d %q", bound, resp.StatusCode, string(body))
		}
	}

	if err := app.Shutdown(); err != nil {
		t.Fatalf("app.Shutdown: %v", err)
	}
	if err := <-errCh; err != nil {
		t.Fatalf("app.Listener returned error: %v", err)
	}
}
