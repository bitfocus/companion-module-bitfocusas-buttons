/**
 * Device identity for the Buttons third-party surface protocol.
 *
 * Each surface owns a self-signed RSA-2048 certificate. During the handshake both sides sign the other's 32-byte
 * nonce concatenated with a little-endian uint64 millisecond timestamp, using RSA PKCS#1 v1.5 with SHA-256.
 *
 * Node's crypto module can generate keys and sign data, but cannot create X.509 certificates, so a minimal DER
 * encoder is included here to build the self-signed certificate.
 */
import {
	X509Certificate,
	constants as cryptoConstants,
	createHash,
	createPrivateKey,
	createPublicKey,
	generateKeyPair,
	randomBytes,
	sign,
	verify,
	type KeyObject,
} from 'node:crypto'
import { promisify } from 'node:util'

const generateKeyPairAsync = promisify(generateKeyPair)

export const NONCE_LENGTH = 32
const RSA_KEY_BITS = 2048
const MIN_RSA_KEY_BITS = 2048
const CERT_VALIDITY_YEARS = 20

export interface DeviceIdentity {
	certificate: string
	privateKey: string
}

// ---- Minimal DER encoding -------------------------------------------------

function derLength(length: number): Buffer {
	if (length < 0x80) return Buffer.from([length])
	const bytes: number[] = []
	let remaining = length
	while (remaining > 0) {
		bytes.unshift(remaining & 0xff)
		remaining = Math.floor(remaining / 256)
	}
	return Buffer.from([0x80 | bytes.length, ...bytes])
}

function tlv(tag: number, ...content: Buffer[]): Buffer {
	const body = Buffer.concat(content)
	return Buffer.concat([Buffer.from([tag]), derLength(body.length), body])
}

const derSequence = (...items: Buffer[]): Buffer => tlv(0x30, ...items)
const derSet = (...items: Buffer[]): Buffer => tlv(0x31, ...items)
const derNull = (): Buffer => Buffer.from([0x05, 0x00])
const derBoolean = (value: boolean): Buffer => tlv(0x01, Buffer.from([value ? 0xff : 0x00]))
const derOctetString = (content: Buffer): Buffer => tlv(0x04, content)
const derUtf8String = (value: string): Buffer => tlv(0x0c, Buffer.from(value, 'utf8'))
const derBitString = (content: Buffer, unusedBits = 0): Buffer => tlv(0x03, Buffer.from([unusedBits]), content)
const derExplicit = (tagNumber: number, content: Buffer): Buffer => tlv(0xa0 | tagNumber, content)

function derUnsignedInteger(value: Buffer): Buffer {
	let start = 0
	while (start < value.length - 1 && value[start] === 0) start++
	let body = value.subarray(start)
	if ((body[0] ?? 0) & 0x80) body = Buffer.concat([Buffer.from([0]), body])
	return tlv(0x02, body)
}

function derOid(oid: string): Buffer {
	const parts = oid.split('.').map((part) => Number.parseInt(part, 10))
	const [first = 0, second = 0, ...rest] = parts
	const bytes: number[] = [first * 40 + second]
	for (const part of rest) {
		const chunk: number[] = [part & 0x7f]
		let remaining = Math.floor(part / 128)
		while (remaining > 0) {
			chunk.unshift((remaining & 0x7f) | 0x80)
			remaining = Math.floor(remaining / 128)
		}
		bytes.push(...chunk)
	}
	return tlv(0x06, Buffer.from(bytes))
}

function derTime(date: Date): Buffer {
	const pad = (value: number) => String(value).padStart(2, '0')
	const year = date.getUTCFullYear()
	const rest =
		pad(date.getUTCMonth() + 1) +
		pad(date.getUTCDate()) +
		pad(date.getUTCHours()) +
		pad(date.getUTCMinutes()) +
		pad(date.getUTCSeconds()) +
		'Z'
	// RFC 5280: UTCTime until the end of 2049, GeneralizedTime from 2050
	if (year < 2050) return tlv(0x17, Buffer.from(pad(year % 100) + rest, 'ascii'))
	return tlv(0x18, Buffer.from(String(year) + rest, 'ascii'))
}

const OID_SHA256_WITH_RSA = '1.2.840.113549.1.1.11'
const OID_COMMON_NAME = '2.5.4.3'
const OID_ORGANIZATION = '2.5.4.10'
const OID_BASIC_CONSTRAINTS = '2.5.29.19'
const OID_KEY_USAGE = '2.5.29.15'

function derName(commonName: string, organization: string): Buffer {
	return derSequence(
		derSet(derSequence(derOid(OID_COMMON_NAME), derUtf8String(commonName))),
		derSet(derSequence(derOid(OID_ORGANIZATION), derUtf8String(organization))),
	)
}

function toPem(label: string, der: Buffer): string {
	const lines = der.toString('base64').match(/.{1,64}/g) ?? []
	return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`
}

// ---- Identity generation ---------------------------------------------------

/** Generate a fresh RSA-2048 key pair and a self-signed certificate for it */
export async function generateDeviceIdentity(commonName: string): Promise<DeviceIdentity> {
	const { publicKey, privateKey } = await generateKeyPairAsync('rsa', {
		modulusLength: RSA_KEY_BITS,
		publicExponent: 0x10001,
	})

	const algorithm = derSequence(derOid(OID_SHA256_WITH_RSA), derNull())
	const name = derName(commonName.trim() || 'Companion', 'Bitfocus Companion')

	const serial = randomBytes(16)
	serial[0] = ((serial[0] ?? 0) & 0x7f) | 0x01 // positive and non-zero

	const notBefore = new Date(Date.now() - 60_000) // tolerate small clock skew on the other side
	const notAfter = new Date(notBefore)
	notAfter.setUTCFullYear(notAfter.getUTCFullYear() + CERT_VALIDITY_YEARS)

	const extensions = derSequence(
		// basicConstraints: critical, cA = false (the default, so an empty sequence)
		derSequence(derOid(OID_BASIC_CONSTRAINTS), derBoolean(true), derOctetString(derSequence())),
		// keyUsage: critical, digitalSignature only
		derSequence(derOid(OID_KEY_USAGE), derBoolean(true), derOctetString(derBitString(Buffer.from([0x80]), 7))),
	)

	const tbsCertificate = derSequence(
		derExplicit(0, derUnsignedInteger(Buffer.from([2]))), // version v3
		derUnsignedInteger(serial),
		algorithm,
		name, // issuer
		derSequence(derTime(notBefore), derTime(notAfter)),
		name, // subject
		publicKey.export({ type: 'spki', format: 'der' }),
		derExplicit(3, extensions),
	)

	const signature = sign('sha256', tbsCertificate, privateKey)
	const certificateDer = derSequence(tbsCertificate, algorithm, derBitString(signature))

	return {
		certificate: toPem('CERTIFICATE', certificateDer),
		privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
	}
}

/** Check that a stored identity is usable: the certificate parses and matches the private key */
export function isIdentityValid(identity: Partial<DeviceIdentity>): identity is DeviceIdentity {
	if (!identity.certificate || !identity.privateKey) return false
	try {
		const certificate = new X509Certificate(identity.certificate)
		const privateKey = createPrivateKey(identity.privateKey)
		if (!certificate.checkPrivateKey(privateKey)) return false
		return checkRsaKey(certificate.publicKey) === null
	} catch {
		return false
	}
}

// ---- Fingerprints and challenges -------------------------------------------

/** SHA-256 of the certificate DER, as 64 lowercase hex characters */
export function certificateFingerprint(certificatePem: string): string {
	const certificate = new X509Certificate(certificatePem)
	return createHash('sha256').update(certificate.raw).digest('hex')
}

/** The 40 byte payload that is signed: nonce || uint64 little-endian millisecond timestamp */
export function challengePayload(nonce: Buffer, timestamp: number): Buffer {
	if (nonce.length !== NONCE_LENGTH) throw new Error(`nonce must be ${NONCE_LENGTH} bytes, got ${nonce.length}`)
	if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new Error('timestamp must be a non-negative integer')
	const payload = Buffer.alloc(NONCE_LENGTH + 8)
	nonce.copy(payload, 0)
	payload.writeBigUInt64LE(BigInt(timestamp), NONCE_LENGTH)
	return payload
}

export function generateNonce(): Buffer {
	return randomBytes(NONCE_LENGTH)
}

/** Sign a challenge, returning the raw RSA signature */
export function signChallenge(nonce: Buffer, timestamp: number, privateKeyPem: string): Buffer {
	return sign('sha256', challengePayload(nonce, timestamp), {
		key: createPrivateKey(privateKeyPem),
		padding: cryptoConstants.RSA_PKCS1_PADDING,
	})
}

/** Returns a reason the key is unacceptable, or null if it is fine */
function checkRsaKey(key: KeyObject): string | null {
	if (key.asymmetricKeyType !== 'rsa') return `unsupported key type ${key.asymmetricKeyType ?? 'unknown'}`
	const details = key.asymmetricKeyDetails
	if (!details?.modulusLength || details.modulusLength < MIN_RSA_KEY_BITS) return 'RSA key is too small'
	if (details.publicExponent !== undefined && details.publicExponent < 65537n) return 'RSA public exponent is too small'
	return null
}

/** Verify a signature over our own challenge, made by the holder of the given certificate */
export function verifyChallenge(nonce: Buffer, timestamp: number, signature: Buffer, certificatePem: string): boolean {
	const publicKey = createPublicKey(
		new X509Certificate(certificatePem).publicKey.export({ type: 'spki', format: 'pem' }),
	)
	if (checkRsaKey(publicKey) !== null) return false
	return verify(
		'sha256',
		challengePayload(nonce, timestamp),
		{ key: publicKey, padding: cryptoConstants.RSA_PKCS1_PADDING },
		signature,
	)
}

/** Strict standard base64 decode; returns null on invalid input */
export function decodeBase64(value: string): Buffer | null {
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) return null
	return Buffer.from(value, 'base64')
}
