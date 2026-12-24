import { readFileSync } from 'node:fs';
import { abrirPfx } from './integracoes/certificado.js';
import { emailValido } from './integracoes/smtp.js';
export function carregarConfig(e = process.env) {
  const erros = [], c = { ambiente: e.AMBIENTE || 'simulado', porta: Number(e.PORTA || 8080), host: e.HOST || '127.0.0.1', banco: e.BANCO || './dados/contador.db', escritorio: e.ESCRITORIO_NOME || 'Meu escritório contábil', chaveMestra: e.CHAVE_MESTRA, origem: e.AUTH_ORIGEM || '', clientId: e.GOOGLE_CLIENT_ID || '', admin: (e.ADMIN_EMAIL || '').trim().toLowerCase(), confiarProxy: e.CONFIAR_PROXY === '1', painelHash: (e.PAINEL_TOKEN_SHA256 || '').trim().toLowerCase(), intervalo: Math.max(10, Number(e.CICLO_MINUTOS || 60)) };
  if (!['simulado', 'producao'].includes(c.ambiente)) erros.push('AMBIENTE deve ser "simulado" ou "producao"');
  if (Buffer.from(c.chaveMestra || '', 'base64').length !== 32) erros.push('CHAVE_MESTRA: gere com "openssl rand -base64 32"');
  if (!/^(https:\/\/[a-z0-9.-]+(:\d+)?|http:\/\/localhost(:\d+)?)$/.test(c.origem)) erros.push('AUTH_ORIGEM: a origem exata do site, ex.: https://contador.suaempresa.com.br, sem barra no fim');
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(c.clientId)) erros.push('GOOGLE_CLIENT_ID: o ID do cliente OAuth criado no Google Cloud');
  if (!emailValido(c.admin)) erros.push('ADMIN_EMAIL: a conta Google do primeiro administrador');
  if (c.painelHash && !/^[0-9a-f]{64}$/.test(c.painelHash)) erros.push('PAINEL_TOKEN_SHA256: o SHA-256 do token (64 caracteres), não o token');
  const versao = e.NFSE_LEIAUTE || (c.ambiente === 'producao' ? '1.01' : '1.02'); if (!['1.01', '1.02'].includes(versao)) erros.push('NFSE_LEIAUTE deve ser 1.01 ou 1.02');
  c.nfse = c.ambiente === 'producao' ? { teste: false, versao } : e.NFSE_TESTE === '1' ? { teste: true, versao } : null;
  if (e.ICP_BRASIL_RAIZES) try { c.raizes = readFileSync(e.ICP_BRASIL_RAIZES, 'utf8'); if (!c.raizes.includes('BEGIN CERTIFICATE')) erros.push('ICP_BRASIL_RAIZES deve ser um arquivo PEM'); } catch (x) { erros.push('ICP_BRASIL_RAIZES: ' + x.message); }
  if (c.ambiente === 'producao') {
    for (const k of ['SERPRO_CONSUMER_KEY', 'SERPRO_CONSUMER_SECRET', 'CERT_ESCRITORIO_ARQUIVO', 'SMTP_HOST', 'SMTP_DE']) if (!e[k]) erros.push(`${k} é obrigatório em produção`);
    if (!erros.length) {
      try { c.certificado = abrirPfx(readFileSync(e.CERT_ESCRITORIO_ARQUIVO), e.CERT_ESCRITORIO_SENHA); } catch (x) { erros.push('Certificado do escritório: ' + x.message); }
      c.serpro = { consumerKey: e.SERPRO_CONSUMER_KEY, consumerSecret: e.SERPRO_CONSUMER_SECRET };
      c.smtp = { host: e.SMTP_HOST, porta: Number(e.SMTP_PORTA || 587), usuario: e.SMTP_USUARIO, senha: e.SMTP_SENHA, de: e.SMTP_DE, nomeDe: c.escritorio, responder: e.SMTP_RESPONDER };
    }
  }
  if (erros.length) throw Object.assign(new Error('Configuração incompleta:\n  - ' + erros.join('\n  - ')), { configuracao: true });
  return c;
}
