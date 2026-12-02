import { describe, expect, test, vi, beforeAll, afterAll, afterEach } from 'vitest'
import http from 'http'
import net from 'net'
import dns from 'dns'
import { fetchPublicUrl, publicOnlyLookup } from './fetchPublicUrl.js'

let server
let base

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/image.png') {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end('png-bytes')
    } else if (req.url === '/plain') {
      res.end('no-type')
    } else if (req.url === '/redirect') {
      res.writeHead(302, { location: '/image.png' })
      res.end()
    } else if (req.url === '/loop') {
      res.writeHead(302, { location: '/loop' })
      res.end()
    } else if (req.url === '/huge') {
      res.writeHead(200, { 'content-type': 'image/png' })
      const chunk = Buffer.alloc(1024 * 1024)
      for (let index = 0; index < 21; index++) {
        res.write(chunk)
      }
      res.end()
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://localhost:${server.address().port}`
})

afterAll(() => {
  server.close()
})

afterEach(() => {
  vi.restoreAllMocks()
})

function allowPrivateAddresses () {
  vi.spyOn(net.BlockList.prototype, 'check').mockReturnValue(false)
}

describe('fetchPublicUrl', () => {
  test('rejects a non-http(s) link', async () => {
    await expect(fetchPublicUrl('file:///etc/passwd')).rejects.toThrow('only http(s) links are allowed')
  })

  test('rejects private and internal IP literals', async () => {
    await expect(fetchPublicUrl('http://127.0.0.1/a.png')).rejects.toThrow('127.0.0.1 is a private or internal address')
    await expect(fetchPublicUrl('http://169.254.169.254/latest')).rejects.toThrow('169.254.169.254 is a private or internal address')
    await expect(fetchPublicUrl('http://[::1]/a.png')).rejects.toThrow('::1 is a private or internal address')
  })

  test('rejects a host name that resolves to a private address', async () => {
    await expect(fetchPublicUrl(`${base}/image.png`)).rejects.toThrow('localhost points to a private or internal address')
  })

  test('fetches an allowed address, following redirects', async () => {
    allowPrivateAddresses()

    const res = await fetchPublicUrl(`${base}/redirect`)

    expect(res.ok).toBe(true)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect((await res.arrayBuffer()).toString()).toBe('png-bytes')
  })

  test('reports a non-OK response and a missing content type', async () => {
    allowPrivateAddresses()

    const missing = await fetchPublicUrl(`http://127.0.0.1:${server.address().port}/missing`)
    const plain = await fetchPublicUrl(`${base}/plain`)

    expect(missing.ok).toBe(false)
    expect(missing.status).toBe(404)
    expect(plain.headers.get('content-type')).toBe('')
  })

  test('stops after too many redirects', async () => {
    allowPrivateAddresses()

    await expect(fetchPublicUrl(`${base}/loop`)).rejects.toThrow('too many redirects')
  })

  test('stops reading an image larger than 20 MB', async () => {
    allowPrivateAddresses()

    await expect(fetchPublicUrl(`${base}/huge`)).rejects.toThrow('the image is larger than 20 MB')
  })

  test('reports a connection failure over https', async () => {
    allowPrivateAddresses()

    await expect(fetchPublicUrl(`https://localhost:${server.address().port}/image.png`)).rejects.toThrow()
  })
})

describe('publicOnlyLookup', () => {
  test('passes on a lookup error', async () => {
    const err = await new Promise(resolve => publicOnlyLookup('nope.invalid', {}, resolve))

    expect(err.code).toMatch(/ENOTFOUND|EAI_AGAIN/)
  })

  test('answers with a single address when all addresses were not asked for', async () => {
    allowPrivateAddresses()

    const [err, address, family] = await new Promise(resolve => publicOnlyLookup('localhost', { family: 4 }, (...args) => resolve(args)))

    expect(err).toBeNull()
    expect(address).toBe('127.0.0.1')
    expect(family).toBe(4)
  })

  test('answers with every address when all were asked for', async () => {
    allowPrivateAddresses()

    const [err, addresses] = await new Promise(resolve => publicOnlyLookup('localhost', { all: true, family: 4 }, (...args) => resolve(args)))

    expect(err).toBeNull()
    expect(addresses.length).toBeGreaterThan(0)
    expect(addresses.every(item => item.address === '127.0.0.1' && item.family === 4)).toBe(true)
  })

  test('allows public addresses and blocks IPv4-mapped private ones', async () => {
    vi.spyOn(dns, 'lookup').mockImplementation((hostname, options, callback) => callback(null, hostname === 'public.test'
      ? [{ address: '142.250.185.68', family: 4 }, { address: '2a00:1450:4001:82a::2004', family: 6 }]
      : [{ address: '::ffff:10.0.0.1', family: 6 }]))

    const [err, addresses] = await new Promise(resolve => publicOnlyLookup('public.test', { all: true }, (...args) => resolve(args)))
    const [mappedErr] = await new Promise(resolve => publicOnlyLookup('mapped.test', { all: true }, (...args) => resolve(args)))

    expect(err).toBeNull()
    expect(addresses).toHaveLength(2)
    expect(mappedErr.message).toBe('mapped.test points to a private or internal address')
  })
})
