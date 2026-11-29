import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { connect } from 'node:tls'
import { promisify } from 'node:util'

const run = promisify(execFile)
const extensions = `
[issuer]
basicConstraints=critical,CA:TRUE,pathlen:0
keyUsage=critical,keyCertSign,cRLSign
nameConstraints=critical,permitted;IP:127.0.0.1/255.255.255.255,permitted;DNS:wrong-name.nox.test
[valid]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:127.0.0.1
[wrongName]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:wrong-name.nox.test
`

async function findOpenSsl(): Promise<string> {
  try {
    await run('openssl.exe', ['version'])
    return 'openssl.exe'
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error
    const { stdout } = await run('git', ['--exec-path'])
    return resolve(stdout.trim(), '../../../usr/bin/openssl.exe')
  }
}

export async function createTlsMaterial() {
  const tlsTemp = await realpath(tmpdir())
  const directory = await realpath(await mkdtemp(join(tlsTemp, 'nox-tls-')))
  const relativeDirectory = relative(tlsTemp, directory)
  if (
    dirname(relativeDirectory) !== '.' ||
    isAbsolute(relativeDirectory) ||
    !relativeDirectory.startsWith('nox-tls-')
  ) {
    throw new Error('O diretório TLS de teste não pertence à pasta temporária.')
  }
  const remove = () => rm(directory, { recursive: true, force: true })
  try {
    const openssl = await findOpenSsl()
    const execute = (args: string[]) => run(openssl, args, { cwd: directory, timeout: 15_000 })
    await writeFile(join(directory, 'extensions.cnf'), extensions)
    await execute([
      'req',
      '-new',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-noenc',
      '-days',
      '1',
      '-keyout',
      'root.key',
      '-out',
      'root.pem',
      '-subj',
      `/CN=Nox Test ${randomUUID()}`,
      '-addext',
      'basicConstraints=critical,CA:TRUE,pathlen:1',
      '-addext',
      'keyUsage=critical,keyCertSign,cRLSign'
    ])
    async function issue(
      name: string,
      parent: string,
      section: string,
      serial: string,
      dates: string[] = ['-days', '1']
    ) {
      await execute([
        'req',
        '-new',
        '-newkey',
        'rsa:2048',
        '-noenc',
        '-subj',
        `/CN=Nox Test ${name}`,
        '-keyout',
        `${name}.key`,
        '-out',
        `${name}.csr`
      ])
      await execute([
        'x509',
        '-req',
        '-in',
        `${name}.csr`,
        '-CA',
        `${parent}.pem`,
        '-CAkey',
        `${parent}.key`,
        '-out',
        `${name}.pem`,
        '-set_serial',
        serial,
        '-extfile',
        'extensions.cnf',
        '-extensions',
        section,
        ...dates
      ])
    }
    await issue('issuer', 'root', 'issuer', '1')
    await Promise.all([
      issue('valid', 'issuer', 'valid', '2'),
      issue('wrongName', 'issuer', 'wrongName', '3'),
      issue('expired', 'issuer', 'valid', '4', [
        '-not_before',
        '20200101000000Z',
        '-not_after',
        '20200102000000Z'
      ])
    ])
    // Só as folhas são necessárias para os servidores de teste.
    await Promise.all(['root.key', 'issuer.key'].map((key) => rm(join(directory, key))))
    const issuer = await readFile(join(directory, 'issuer.pem'), 'utf8')
    async function credentials(name: string) {
      const [key, leaf] = await Promise.all([
        readFile(join(directory, `${name}.key`)),
        readFile(join(directory, `${name}.pem`), 'utf8')
      ])
      return { key, cert: `${leaf}${issuer}` }
    }
    const [valid, wrongName, expired] = await Promise.all(
      ['valid', 'wrongName', 'expired'].map(credentials)
    )
    const root = await readFile(join(directory, 'root.pem'))
    return { valid, wrongName, expired, root, remove }
  } catch (error) {
    await remove()
    throw error
  }
}

export function verifyLoopbackChain(port: number, ca: Buffer) {
  return new Promise<{ fingerprint: string | null; error: string | undefined }>((resolve) => {
    const socket = connect({ host: '127.0.0.1', port, ca, rejectUnauthorized: true })
    socket.setTimeout(5_000, () => socket.destroy(new Error('Tempo limite da verificação TLS.')))
    socket.once('secureConnect', () => {
      resolve({ fingerprint: socket.getPeerCertificate().fingerprint256, error: undefined })
      socket.end()
    })
    socket.once('error', (error: Error & { code?: string }) =>
      resolve({ fingerprint: null, error: error.code ?? error.message })
    )
  })
}
