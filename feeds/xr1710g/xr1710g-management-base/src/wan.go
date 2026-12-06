package main

import (
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"net"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

var be = binary.BigEndian

const discovery = 0x8863

func etherFrame(mac net.HardwareAddr, proto uint16, body []byte) []byte {
	frame := make([]byte, 14+len(body))
	copy(frame, []byte{255, 255, 255, 255, 255, 255})
	copy(frame[6:12], mac)
	be.PutUint16(frame[12:], proto)
	copy(frame[14:], body)
	return frame
}
func appendTag(b []byte, typ uint16, data []byte) []byte {
	b = be.AppendUint16(b, typ)
	b = be.AppendUint16(b, uint16(len(data)))
	return append(b, data...)
}
func padi(mac net.HardwareAddr, token []byte) []byte {
	tags := appendTag(nil, 0x0101, nil)
	tags = appendTag(tags, 0x0103, token)
	p := []byte{0x11, 0x09, 0, 0}
	p = be.AppendUint16(p, uint16(len(tags)))
	return etherFrame(mac, discovery, append(p, tags...))
}
func ipChecksum(b []byte) uint16 {
	var sum uint32
	for len(b) >= 2 {
		sum += uint32(be.Uint16(b))
		b = b[2:]
	}
	if len(b) == 1 {
		sum += uint32(b[0]) << 8
	}
	for sum>>16 != 0 {
		sum = (sum & 65535) + (sum >> 16)
	}
	return ^uint16(sum)
}
func discoverFrame(mac net.HardwareAddr, xid []byte) []byte {
	dh := make([]byte, 300)
	dh[0] = 1
	dh[1] = 1
	dh[2] = 6
	copy(dh[4:8], xid)
	dh[10] = 0x80
	copy(dh[28:34], mac)
	copy(dh[236:], []byte{99, 130, 83, 99, 53, 1, 1, 255})
	ip := make([]byte, 28)
	ip[0] = 0x45
	be.PutUint16(ip[2:], uint16(len(dh)+28))
	ip[8] = 64
	ip[9] = 17
	copy(ip[16:], []byte{255, 255, 255, 255})
	be.PutUint16(ip[10:], ipChecksum(ip[:20]))
	be.PutUint16(ip[20:], 68)
	be.PutUint16(ip[22:], 67)
	be.PutUint16(ip[24:], uint16(len(dh)+8))
	return etherFrame(mac, 0x0800, append(ip, dh...))
}
func pado(p, token []byte) (bool, any) {
	if len(p) < 6 || p[0] != 0x11 || p[1] != 7 || be.Uint16(p[2:]) != 0 || int(be.Uint16(p[4:])) > len(p)-6 {
		return false, nil
	}
	tags := p[6 : 6+int(be.Uint16(p[4:]))]
	var name any
	var ac, service, match bool
	for len(tags) > 0 {
		if len(tags) < 4 {
			return false, nil
		}
		typ := be.Uint16(tags)
		n := int(be.Uint16(tags[2:]))
		tags = tags[4:]
		if len(tags) < n {
			return false, nil
		}
		v := tags[:n]
		tags = tags[n:]
		switch typ {
		case 0x0103:
			if match || !bytes.Equal(v, token) {
				return false, nil
			}
			match = true
		case 0x0101:
			service = true
		case 0x0102:
			ac = true
			if n > 0 && n <= 128 && bytes.IndexFunc(v, func(r rune) bool { return r < 32 || r > 126 || strings.ContainsRune("<>&\"'", r) }) < 0 {
				name = string(v)
			}
		case 0x0201, 0x0202, 0x0203:
			return false, nil
		}
	}
	return ac && service && match, name
}
func dhcpOffer(ip, xid []byte, mac net.HardwareAddr) bool {
	if len(ip) < 28 || ip[0]>>4 != 4 || ip[9] != 17 || be.Uint16(ip[6:])&0x3fff != 0 {
		return false
	}
	h := int(ip[0]&15) * 4
	end := int(be.Uint16(ip[2:]))
	if h < 20 || end > len(ip) || end < h+8 || ipChecksum(ip[:h]) != 0 {
		return false
	}
	udp := ip[h:end]
	l := int(be.Uint16(udp[4:]))
	if l < 248 || l > len(udp) || be.Uint16(udp) != 67 || be.Uint16(udp[2:]) != 68 {
		return false
	}
	p := udp[8:l]
	if p[0] != 2 || p[1] != 1 || p[2] != 6 || !bytes.Equal(p[4:8], xid) || !bytes.Equal(p[28:34], mac) || !bytes.Equal(p[236:240], []byte{99, 130, 83, 99}) || !net.IP(p[16:20]).IsGlobalUnicast() {
		return false
	}
	var offer, server bool
	for opts := p[240:]; len(opts) > 0; {
		tag := opts[0]
		opts = opts[1:]
		if tag == 255 {
			return offer && server
		}
		if tag == 0 {
			continue
		}
		if len(opts) < 1 || int(opts[0]) >= len(opts) {
			return false
		}
		n := int(opts[0])
		v := opts[1 : 1+n]
		opts = opts[n+1:]
		if tag == 53 {
			if n != 1 || v[0] != 2 || offer {
				return false
			}
			offer = true
		}
		if tag == 54 {
			if n != 4 || !net.IP(v).IsGlobalUnicast() {
				return false
			}
			server = true
		}
	}
	return false
}
func wanDetect() (object, error) {
	until := time.Now().Add(4 * time.Second)
	unlock, e := extLock("wan")
	if e != nil {
		return nil, e
	}
	defer unlock.Close()
	wan, e := net.InterfaceByName("wan")
	if e != nil || len(wan.HardwareAddr) != 6 {
		return nil, refusal("wan_link_unavailable")
	}
	carrier := fileText("/sys/class/net/wan/carrier")
	// Linux returns EINVAL for carrier on an administratively down netdev.
	// An existing device with IFF_UP clear cannot have a usable link.
	if carrier != "0" && carrier != "1" && wan.Flags&net.FlagUp != 0 {
		return nil, refusal("wan_link_unavailable")
	}
	up := wan.Flags&net.FlagUp != 0 && carrier == "1"
	result := object{"link_up": up, "link_speed_mbps": nil, "detected": "no_link", "pppoe_ac_seen": false, "dhcp_offer_seen": false, "ac_name": nil, "applied": false}
	if !up {
		return result, nil
	}
	if n, e := strconv.Atoi(fileText("/sys/class/net/wan/speed")); e == nil && n > 0 {
		result["link_speed_mbps"] = n
	}
	var nonce [12]byte
	if _, e = rand.Read(nonce[:]); e != nil {
		return nil, e
	}
	proto := int(binary.NativeEndian.Uint16([]byte{0, unix.ETH_P_ALL}))
	fd, e := unix.Socket(unix.AF_PACKET, unix.SOCK_RAW|unix.SOCK_CLOEXEC|unix.SOCK_NONBLOCK, proto)
	if e != nil {
		return nil, refusal("wan_probe_unavailable")
	}
	defer unix.Close(fd)
	addr := &unix.SockaddrLinklayer{Protocol: uint16(proto), Ifindex: wan.Index}
	if e = unix.Bind(fd, addr); e != nil {
		return nil, e
	}
	for _, frame := range [][]byte{padi(wan.HardwareAddr, nonce[4:]), discoverFrame(wan.HardwareAddr, nonce[:4])} {
		if e = unix.Sendto(fd, frame, 0, addr); e != nil {
			return nil, refusal("wan_probe_failed")
		}
	}
	var ac, dhcp bool
	var buf [2048]byte
	for time.Now().Before(until) && !(ac && dhcp) {
		polls := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}
		_, e = unix.Poll(polls, max(0, int(time.Until(until).Milliseconds())+1))
		if e == unix.EINTR {
			continue
		}
		if e != nil {
			return nil, e
		}
		n, from, e := unix.Recvfrom(fd, buf[:], 0)
		if e == unix.EAGAIN || e == unix.EINTR {
			continue
		}
		if e != nil {
			return nil, e
		}
		src, ok := from.(*unix.SockaddrLinklayer)
		if !ok || src.Ifindex != wan.Index || src.Pkttype == unix.PACKET_OUTGOING || n < 14 {
			continue
		}
		f := buf[:n]
		if bytes.Equal(f[6:12], wan.HardwareAddr) || f[6]&1 != 0 {
			continue
		}
		own := bytes.Equal(f[:6], wan.HardwareAddr)
		switch be.Uint16(f[12:14]) {
		case discovery:
			if own {
				if ok, name := pado(f[14:], nonce[4:]); ok {
					ac = true
					result["ac_name"] = name
				}
			}
		case 0x0800:
			if (own || bytes.Equal(f[:6], []byte{255, 255, 255, 255, 255, 255})) && dhcpOffer(f[14:], nonce[:4], wan.HardwareAddr) {
				dhcp = true
			}
		}
	}
	result["pppoe_ac_seen"] = ac
	result["dhcp_offer_seen"] = dhcp
	switch {
	case ac:
		result["detected"] = "pppoe"
	case dhcp:
		result["detected"] = "dhcp"
	default:
		result["detected"] = "static_or_unknown"
	}
	return result, nil
}
