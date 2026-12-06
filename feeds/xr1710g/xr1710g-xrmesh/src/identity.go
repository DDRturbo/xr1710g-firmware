package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"time"
)

// A separate commissioning directory is created exclusively. Only its public PEM travels.
func identity(dir, role string) error {
	if role != "gateway" && role != "node" {
		return reject("invalid_role")
	}
	if e := os.Mkdir(dir, 0700); e != nil {
		return e
	}
	pub, key, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		return e
	}
	serial, e := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 126))
	if e != nil {
		return e
	}
	cert := x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: "xrmesh-" + role}, NotBefore: time.Now().Add(-24 * time.Hour), NotAfter: time.Now().AddDate(10, 0, 0), KeyUsage: x509.KeyUsageDigitalSignature}
	if role == "gateway" {
		cert.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
		cert.DNSNames = []string{"xrmesh-gateway"}
	} else {
		cert.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
	}
	der, e := x509.CreateCertificate(rand.Reader, &cert, &cert, pub, key)
	if e != nil {
		return e
	}
	pk, e := x509.MarshalPKCS8PrivateKey(key)
	if e != nil {
		return e
	}
	if e = os.WriteFile(filepath.Join(dir, "identity.key"), pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pk}), 0600); e != nil {
		return e
	}
	return os.WriteFile(filepath.Join(dir, "identity.pem"), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0644)
}
func tlsConfig(dir string, server bool) (*tls.Config, error) {
	keyPath := filepath.Join(dir, "identity.key")
	st, e := os.Lstat(keyPath)
	if e != nil || !st.Mode().IsRegular() || st.Mode().Perm()&0077 != 0 {
		return nil, reject("private_identity_required")
	}
	own, e := tls.LoadX509KeyPair(filepath.Join(dir, "identity.pem"), keyPath)
	if e != nil {
		return nil, e
	}
	c := &tls.Config{Certificates: []tls.Certificate{own}, MinVersion: tls.VersionTLS13, SessionTicketsDisabled: true}
	if server {
		c.ClientAuth = tls.RequireAnyClientCert
		c.VerifyConnection = func(s tls.ConnectionState) error {
			if len(s.PeerCertificates) != 1 {
				return reject("identity_required")
			}
			p := s.PeerCertificates[0]
			if p.PublicKeyAlgorithm != x509.Ed25519 || len(p.ExtKeyUsage) != 1 || p.ExtKeyUsage[0] != x509.ExtKeyUsageClientAuth ||
				time.Now().Before(p.NotBefore) || time.Now().After(p.NotAfter) {
				return reject("invalid_identity")
			}
			return p.CheckSignature(p.SignatureAlgorithm, p.RawTBSCertificate, p.Signature)
		}
	} else {
		raw, e := os.ReadFile(filepath.Join(dir, "gateway.pem"))
		if e != nil {
			return nil, e
		}
		block, _ := pem.Decode(raw)
		if block == nil {
			return nil, reject("invalid_gateway")
		}
		pinned, e := x509.ParseCertificate(block.Bytes)
		if e != nil {
			return nil, e
		}
		c.RootCAs = x509.NewCertPool()
		c.RootCAs.AddCert(pinned)
		c.ServerName = "xrmesh-gateway"
		c.VerifyConnection = func(s tls.ConnectionState) error {
			if len(s.PeerCertificates) != 1 || !pinned.Equal(s.PeerCertificates[0]) {
				return reject("gateway_pin")
			}
			return nil
		}
	}
	return c, nil
}
