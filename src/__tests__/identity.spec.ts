import { X509Certificate } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
	certificateFingerprint,
	challengePayload,
	generateDeviceIdentity,
	generateNonce,
	isIdentityValid,
	signChallenge,
	verifyChallenge,
} from '../identity.js'

// Golden vector published in the Buttons third-party surface protocol documentation
const GOLDEN_NONCE = Buffer.alloc(32, 0x07)
const GOLDEN_TIMESTAMP = 1700000000000
const GOLDEN_PAYLOAD_HEX = '07070707070707070707070707070707070707070707070707070707070707070068e5cf8b010000'
const GOLDEN_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIDPTCCAiWgAwIBAgIUJ5PiHMiOeeI8lVSSRIqVbX2uPIUwDQYJKoZIhvcNAQEL
BQAwLjEWMBQGA1UEAwwNZ29sZGVuLXZlY3RvcjEUMBIGA1UECgwLQml0Zm9jdXMg
QVMwHhcNMjYwODE0MDA1MTAxWhcNMzYwODExMDA1MTAxWjAuMRYwFAYDVQQDDA1n
b2xkZW4tdmVjdG9yMRQwEgYDVQQKDAtCaXRmb2N1cyBBUzCCASIwDQYJKoZIhvcN
AQEBBQADggEPADCCAQoCggEBAKchB4rw9wW/K8Ip6vfKqpAEXFY5J3oBo2MK9jHO
RzGw6JVdqJAb2nlHFEF84aMX2QAbtHLCdJwT+JKPcZhNO0HpKLqy6F92CejOXHvO
hC05gq10t7PyZOAQtKPKEWQIZAdeqBd1kzrtU46bvOgXczixsBxTmap77wjfIjG+
vxFCJXJ1Gd7pqs1Zv+t4KC/9Hrp4iuPhEbbRODYbkWwmD0Bjm6aH9SEs43N7/jtn
DSewPbWCPTFbUFHBqcFkYE5lvKhvaxRIfd4Q9DZ004YJT/ycGl88SfK10uopyzKl
9z2sE6adDO0qptNATT3Mgy8fXAIk7KknzbKj3PURNS22QUECAwEAAaNTMFEwHQYD
VR0OBBYEFETHwivMFE9ewDmJbFiPTiJdofGSMB8GA1UdIwQYMBaAFETHwivMFE9e
wDmJbFiPTiJdofGSMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEB
AJ8sWxoY7UnCYErUOoR/7RaWHZS9gZEhqHuMY0Jbjoj8ZF1jaIpfV/Zc6tCLjGBL
gTWluuSOOaj2ZCXXVY206sOCQiF3Jg/nwcSFzKdyDpGlCXXn+PAY+OrCw6z+WNWF
569R+6y6aue9Y9mxkMJdKqOtzE/Xxa2VdIJfSFxJlHc/Vz56HYhZ3nzzxyVLXEqF
i3m2Z2Bp+2H0iOAse1+gvEZArGSORI/fC4EUmxQ2/dXh3nHIAW8qonJ2JQz9uF/0
9bnNrOBbJBuMG9XNeqqLVPxyvRwC4wezlDi1/VMJ6eIw1LwO8bmMeDtaSQDhqElb
bymBO7eYX9f4U8gpAcbUVTA=
-----END CERTIFICATE-----`
const GOLDEN_FINGERPRINT = 'f24abea0df995d9473f1394689922cf9a77124817c55d7d92a6de6104fd7b18d'
const GOLDEN_SIGNATURE =
	'Npzw7JcuDe7lcz7KKsl+ebr9UwxfN1jVQgxYFno5aw47w4oZyyfUHbcrgcA319fgsek8QtabMF1zg9mzlCxoRFvMkMFiHiZHkK8GjiknsXc0k6UC1iIfSthixsRj9K5Y+OeUOHhDsb73qXv3v7XJLyItaKeRZUHgBA9yFrYrXKBQUVVUl1OYntPt7gCxshqIvKlDJ4lyVtiUD8g/zoODfD7Nb5s8q/i0NJeL4ekFT6oTnBvQgKPbP+TF8Zq5P/nXKeXh+5maCfimETFKfBHuzDRCKqp2eA+QLFpYr2QGUwKpuvXXqvbB2A1y+EI54mFiosl+dMSDeqIJJAWsmYCGuQ=='

describe('golden vector', () => {
	it('builds the challenge payload', () => {
		expect(challengePayload(GOLDEN_NONCE, GOLDEN_TIMESTAMP).toString('hex')).toBe(GOLDEN_PAYLOAD_HEX)
	})

	it('fingerprints the certificate DER', () => {
		expect(certificateFingerprint(GOLDEN_CERTIFICATE)).toBe(GOLDEN_FINGERPRINT)
		// PEM line endings must not matter
		expect(certificateFingerprint(GOLDEN_CERTIFICATE.replace(/\n/g, '\r\n'))).toBe(GOLDEN_FINGERPRINT)
	})

	it('verifies the signature', () => {
		const signature = Buffer.from(GOLDEN_SIGNATURE, 'base64')
		expect(verifyChallenge(GOLDEN_NONCE, GOLDEN_TIMESTAMP, signature, GOLDEN_CERTIFICATE)).toBe(true)
		expect(verifyChallenge(GOLDEN_NONCE, GOLDEN_TIMESTAMP + 1, signature, GOLDEN_CERTIFICATE)).toBe(false)
	})
})

describe('generated identity', () => {
	it('produces a valid self-signed certificate that round-trips a challenge', async () => {
		const identity = await generateDeviceIdentity('Test Panel')
		expect(isIdentityValid(identity)).toBe(true)

		const cert = new X509Certificate(identity.certificate)
		expect(cert.subject).toContain('CN=Test Panel')
		expect(cert.verify(cert.publicKey)).toBe(true)
		expect(cert.ca).toBe(false)
		expect(certificateFingerprint(identity.certificate)).toMatch(/^[0-9a-f]{64}$/)

		const nonce = generateNonce()
		const timestamp = Date.now()
		const signature = signChallenge(nonce, timestamp, identity.privateKey)
		expect(signature.length).toBe(256)
		expect(verifyChallenge(nonce, timestamp, signature, identity.certificate)).toBe(true)
	})

	it('rejects mismatched keys', async () => {
		const a = await generateDeviceIdentity('A')
		const b = await generateDeviceIdentity('B')
		expect(isIdentityValid({ certificate: a.certificate, privateKey: b.privateKey })).toBe(false)
	})
})
