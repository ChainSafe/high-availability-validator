// Diagnostic only: one authenticated IPv4 exchange per operator, without changing any clock.
// Crypto/framing are from the pinned Meta library. Bounds assume honest server error fields
// and a 500 ppm local counter; this is not a calibrated UTC accuracy experiment or production adapter.
package main

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"net"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/facebook/time/ntp/ntske"
	"github.com/facebook/time/ntp/protocol"
	"github.com/facebook/time/ntp/protocol/nts"
)

func probe(host string, anchor time.Time) map[string]any {
	result := map[string]any{"host": host, "authenticated": false}
	err := exchange(host, anchor, result)
	if err != nil {
		result["error"] = err.Error()
	}
	return result
}

func exchange(host string, anchor time.Time, result map[string]any) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	tlsConfig, err := ntske.ClientTLSConfig("")
	if err != nil {
		return err
	}
	tlsConfig.ServerName = host
	addresses, err := net.DefaultResolver.LookupIP(ctx, "ip4", host)
	if err != nil {
		return err
	}
	if len(addresses) == 0 {
		return fmt.Errorf("no IPv4 address")
	}
	client := ntske.Client{RequestCompliantExport: true, Timeout: 10 * time.Second}
	keys, err := client.Handshake(ctx, net.JoinHostPort(addresses[0].String(), "4460"), tlsConfig)
	if err != nil {
		return fmt.Errorf("NTS-KE: %w", err)
	}
	if len(keys.Cookies) == 0 {
		return fmt.Errorf("no NTS cookie")
	}
	server := keys.NTPServer
	if server == "" {
		server = host
	}
	port := int(keys.NTPPort)
	if port == 0 {
		port = 123
	}
	conn, err := (&net.Dialer{}).DialContext(ctx, "udp4", net.JoinHostPort(server, strconv.Itoa(port)))
	if err != nil {
		return err
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		return err
	}
	uid := make([]byte, nts.MinUniqueIdentifierLen)
	if _, err := rand.Read(uid); err != nil {
		return err
	}
	var origin [8]byte
	if _, err := rand.Read(origin[:]); err != nil {
		return err
	}
	txSec, txFrac := binary.BigEndian.Uint32(origin[:4]), binary.BigEndian.Uint32(origin[4:])
	wire, err := nts.BuildNTSRequest(protocol.Packet{Settings: 0x23, TxTimeSec: txSec, TxTimeFrac: txFrac}, nts.RequestParams{
		AEAD: protocol.AEADAlgorithm(keys.AEAD), C2S: keys.C2S, Cookie: keys.Cookies[0], UniqueID: uid,
	})
	if err != nil {
		return err
	}
	sent := time.Now()
	if _, err := conn.Write(wire); err != nil {
		return err
	}
	buf := make([]byte, 65535)
	n, err := conn.Read(buf)
	received := time.Now()
	if err != nil {
		return fmt.Errorf("NTS UDP: %w", err)
	}
	packet, _, err := nts.VerifyNTSResponse(buf[:n], protocol.AEADAlgorithm(keys.AEAD), keys.S2C, uid)
	if err != nil {
		return fmt.Errorf("NTS authentication: %w", err)
	}
	if packet.OrigTimeSec != txSec || packet.OrigTimeFrac != txFrac {
		return fmt.Errorf("origin mismatch")
	}
	if packet.Settings&7 != 4 || (packet.Settings>>3)&7 != 4 || packet.Settings>>6 != 0 || packet.Stratum == 0 || packet.Stratum > 15 {
		return fmt.Errorf("unsuitable NTP header: settings=%d stratum=%d", packet.Settings, packet.Stratum)
	}
	unixMs := (float64(packet.TxTimeSec) - 2208988800 + float64(packet.TxTimeFrac)/4294967296) * 1000
	// This diagnostic deliberately supports only the current era and a documented sanity window.
	if unixMs < 1577836800000 || unixMs >= 1893456000000 {
		return fmt.Errorf("timestamp outside 2020-2030 diagnostic window")
	}
	rttMs := float64(received.Sub(sent)) / float64(time.Millisecond)
	rootDelayMs := math.Max(0, float64(int32(packet.RootDelay))/65536*1000)
	dispersionMs := float64(packet.RootDispersion) / 65536 * 1000
	serverErrorMs := rootDelayMs/2 + dispersionMs + math.Ldexp(1000, int(packet.Precision))
	lower := math.Floor(unixMs - serverErrorMs)
	upper := math.Ceil(unixMs + serverErrorMs + rttMs/(1-0.0005))
	result["authenticated"] = true
	result["ntpServer"] = server
	result["ntpPort"] = port
	result["stratum"] = packet.Stratum
	result["rttMs"] = rttMs
	result["rootDelayMs"] = rootDelayMs
	result["rootDispersionMs"] = dispersionMs
	result["transmitUnixMs"] = unixMs
	result["earliestMs"] = lower
	result["latestMs"] = upper
	result["radiusMs"] = (upper - lower) / 2
	result["receivedMonotonicMs"] = float64(received.Sub(anchor)) / float64(time.Millisecond)
	result["offsetFromLocalReceiptMs"] = (lower+upper)/2 - float64(received.UnixNano())/1e6
	return nil
}

func main() {
	hosts := []string{"time.cloudflare.com", "ptbtime1.ptb.de", "nts.netnod.se", "bevtime1.metrologie.at", "a.st1.ntp.br", "nts.meta.com"}
	anchor := time.Now()
	results := make([]map[string]any, len(hosts))
	var group sync.WaitGroup
	for i, host := range hosts {
		group.Add(1)
		go func(i int, host string) { defer group.Done(); results[i] = probe(host, anchor) }(i, host)
	}
	group.Wait()
	output := map[string]any{"observedAtLocalUtc": time.Now().UTC().Format(time.RFC3339Nano), "scope": "authenticated NTS over IPv4; conditional bounds, not calibrated UTC accuracy", "assumedCounterDriftPpm": 500, "samples": results}
	encoder := json.NewEncoder(os.Stdout)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(output); err != nil {
		panic(err)
	}
}
