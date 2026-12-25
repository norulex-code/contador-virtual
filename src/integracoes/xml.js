// Leitura de NFS-e nacional e NF-e/NFC-e. Leitor simples por nome de tag, sem DTD nem entidades externas.
import { ErroHttp } from '../nucleo/erro.js';
import { centavos } from '../nucleo/dinheiro.js';
const tag = (x, n) => new RegExp(`<(?:\\w+:)?${n}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${n}>`).exec(x || '')?.[1] ?? '';
const txt = (s) => s.trim().replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const val = (x, n) => txt(tag(x, n));
const doc = (x) => val(x, 'CNPJ') || val(x, 'CPF');

export function lerNfse(xml, chave) {
  const dps = tag(xml, 'infDPS') || xml, valor = val(dps, 'vServ');
  if (!valor) return null;
  const emit = doc(tag(xml, 'emit')) || doc(tag(dps, 'prest'));
  return { tipo: 'NFSE', chave: chave || /<infNFSe[^>]*Id="NFS(\d+)"/.exec(xml)?.[1], emitente: emit, numero: val(xml, 'nNFSe'), data: val(dps, 'dCompet').slice(0, 10), comp: val(dps, 'dCompet').slice(0, 7),
    tomador: val(tag(dps, 'toma'), 'xNome') || null, tomador_doc: doc(tag(dps, 'toma')) || null, descricao: val(dps, 'xDescServ').slice(0, 300), valor: centavos(valor), mercado: val(dps, 'tribISSQN') === '3' ? 'externo' : 'interno', issRetido: /^[23]$/.test(val(dps, 'tpRetISSQN')) };
}
export const lerCancelamentoNfse = (xml) => (/<e10(1101|5102)[ >]/.test(xml) ? val(xml, 'chNFSe') : null);

// CFOPs que são receita: vendas, industrialização, comunicação, transporte, ST, combustíveis e serviços.
// Transferências, remessas, devoluções, bonificações e a nota que repete cupom (x.929) ficam de fora.
const VENDA = /^[567](10[1-9]|11\d|12[0-5]|25\d|30\d|35\d|40[1-5]|65[1-6]|667|932|933)$/;
export function lerNfe(xml) {
  const inf = tag(xml, 'infNFe');
  if (!inf) return null;
  const chave = /<(?:\w+:)?infNFe[^>]*Id="NFe(\w{44})"/.exec(xml)?.[1], ide = tag(inf, 'ide');
  const itens = inf.match(/<(?:\w+:)?det [\s\S]*?<\/(?:\w+:)?det>/g) || [];
  let normal = 0, st = 0, ignorado = 0;
  for (const it of itens) {
    const cfop = val(it, 'CFOP'), n = (k) => (val(it, k) ? centavos(val(it, k)) : 0), v = n('vProd') - n('vDesc') + n('vFrete') + n('vSeg') + n('vOutro');
    if (!VENDA.test(cfop)) { ignorado += v; continue; }
    const csosn = val(it, 'CSOSN') || val(it, 'CST');
    if (csosn === '500' || (csosn === '60' && val(tag(it, 'ICMS'), 'CST') === '60')) st += v; else normal += v;
  }
  const aut = tag(xml, 'infProt');
  return { tipo: val(ide, 'mod') === '65' ? 'NFCE' : 'NFE', chave, emitente: doc(tag(inf, 'emit')), numero: val(ide, 'nNF'), data: val(ide, 'dhEmi').slice(0, 10), comp: val(ide, 'dhEmi').slice(0, 7), tomador: val(tag(inf, 'dest'), 'xNome') || null, tomador_doc: doc(tag(inf, 'dest')) || null,
    saida: val(ide, 'tpNF') === '1', finalidade: val(ide, 'finNFe'), autorizada: val(aut, 'cStat') === '100', producao: val(ide, 'tpAmb') === '1', normal, st, ignorado, exterior: val(ide, 'idDest') === '3' };
}
export const lerCancelamentoNfe = (xml) => (val(xml, 'tpEvento') === '110111' ? val(xml, 'chNFe') : null);
export function exigirXml(x) { if (typeof x !== 'string' || x.length > 5e6 || /<!DOCTYPE|<!ENTITY/i.test(x)) throw new ErroHttp(400, 'XML inválido'); return x; }
