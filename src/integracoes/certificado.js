// Certificado A1 (.pfx/.p12). O openssl converte em memória: o arquivo entra por stdin e a senha por variável de ambiente
// do processo filho; nada é gravado em disco.
import { spawnSync } from 'node:child_process';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { ErroHttp } from '../nucleo/erro.js';

export function abrirPfx(pfx, senha) {
  if (!Buffer.isBuffer(pfx) || pfx.length < 100 || pfx.length > 200_000) throw new ErroHttp(400, 'Arquivo de certificado inválido');
  let saida = null;
  for (const extra of [[], ['-legacy']]) {
    const r = spawnSync('openssl', ['pkcs12', ...extra, '-nodes', '-passin', 'env:SENHA_PFX'], { input: pfx, env: { PATH: process.env.PATH, SENHA_PFX: String(senha ?? '') }, timeout: 15000, maxBuffer: 4e6 });
    if (r.error?.code === 'ENOENT') throw new ErroHttp(500, 'O openssl não está instalado no servidor');
    if (r.status === 0 && r.stdout.length) { saida = r.stdout.toString(); break; }
  }
  if (!saida) throw new ErroHttp(400, 'Não foi possível abrir o certificado: confira o arquivo e a senha');
  const key = /-----BEGIN (?:RSA |ENCRYPTED )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |ENCRYPTED )?PRIVATE KEY-----/.exec(saida)?.[0];
  const certs = saida.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
  if (!key) throw new ErroHttp(400, 'O certificado não contém a chave privada');
  const chave = createPrivateKey(key), folha = certs.find((c) => new X509Certificate(c).checkPrivateKey(chave));
  if (!folha) throw new ErroHttp(400, 'A chave não corresponde ao certificado');
  return lerPem(key, [folha, ...certs.filter((c) => c !== folha)].join('\n'));
}
export function lerPem(key, cert) {
  const x = new X509Certificate(cert);
  const cn = /CN=([^\n]+)/.exec(x.subject)?.[1] || '', cnpj = /:([0-9A-Z]{12}\d{2})$/.exec(cn.trim())?.[1];
  if (!cnpj) throw new ErroHttp(400, 'O certificado não é um e-CNPJ');
  return { key, cert, cnpj, titular: cn.replace(/:[0-9A-Z]{14}$/, ''), validoAte: new Date(x.validTo).toISOString().slice(0, 10) };
}
const blocos = (pem) => (String(pem).match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || []).map((c) => new X509Certificate(c));
const vigente = (x, em) => new Date(x.validFrom) <= em && em <= new Date(x.validTo);
/** A cadeia do certificado chega a uma das raízes dadas? Não consulta revogação. Sem raízes, a resposta é sempre não. */
export function cadeiaConfiavel(pem, raizesPem, em = new Date()) {
  const raizes = blocos(raizesPem || ''), [folha, ...outros] = blocos(pem); let x = folha;
  for (let i = 0; x && i < 6; i++) {
    if (!vigente(x, em)) return false;
    const assinou = (y) => y.ca && vigente(y, em) && x.checkIssued(y) && x.verify(y.publicKey);
    if (raizes.some(assinou)) return true; x = outros.find((y) => y.fingerprint256 !== x.fingerprint256 && assinou(y));
  }
  return false;
}
