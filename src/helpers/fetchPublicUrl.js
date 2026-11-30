import http from 'http'
import https from 'https'
import dns from 'dns'
import net from 'net'

const MAX_REDIRECTS = 5
const MAX_BYTES = 20 * 1024 * 1024
const TIMEOUT_MS = 15000

const blockedAddresses = new net.BlockList()
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) {
  blockedAddresses.addSubnet(address, prefix, 'ipv4')
}
for (const [address, prefix] of [['::', 127], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) {
  blockedAddresses.addSubnet(address, prefix, 'ipv6')
}

function isBlocked (address) {
  return blockedAddresses.check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4')
}

export function publicOnlyLookup (hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) {
      return callback(err)
    }
    if (addresses.some(item => isBlocked(item.address))) {
      return callback(new Error(`${hostname} points to a private or internal address`))
    }
    if (options.all) {
      return callback(null, addresses)
    }
    callback(null, addresses[0].address, addresses[0].family)
  })
}

export function fetchPublicUrl (url, redirectsLeft = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return reject(new Error('only http(s) links are allowed'))
    }
    const host = target.hostname.replace(/^\[|\]$/g, '')
    if (net.isIP(host) && isBlocked(host)) {
      return reject(new Error(`${host} is a private or internal address`))
    }
    const client = target.protocol === 'https:' ? https : http
    const req = client.get(target, { lookup: publicOnlyLookup, signal: AbortSignal.timeout(TIMEOUT_MS) }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        if (!redirectsLeft) {
          return reject(new Error('too many redirects'))
        }
        return resolve(fetchPublicUrl(new URL(res.headers.location, target).href, redirectsLeft - 1))
      }
      const chunks = []
      let size = 0
      res.on('data', chunk => {
        size += chunk.length
        if (size > MAX_BYTES) {
          req.destroy(new Error('the image is larger than 20 MB'))
          return
        }
        chunks.push(chunk)
      })
      res.on('error', reject)
      res.on('end', () => {
        const buffer = Buffer.concat(chunks)
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          headers: new Headers({ 'content-type': res.headers['content-type'] || '' }),
          arrayBuffer: async () => buffer
        })
      })
    })
    req.on('error', reject)
  })
}
