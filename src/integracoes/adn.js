// NFS-e nacional: distribuição pelo Ambiente de Dados Nacional (gratuita), por NSU, com o certificado da empresa.
import zlib from 'node:zlib';
import { pedir, json } from './http.js';
const BASE = 'https://adn.nfse.gov.br/contribuintes/DFe';
export async function baixarNfse({ cnpj, nsu, key, cert }) {
  const r = await pedir(`${BASE}/${String(nsu).padStart(20, '0')}?cnpjConsulta=${encodeURIComponent(cnpj)}&lote=true`, { key, cert });
  const j = json(r.corpo);
  if (r.status === 404 || j?.StatusProcessamento === 'NENHUM_DOCUMENTO_LOCALIZADO') return [];
  if (r.status !== 200 || !j) throw new Error(`Portal Nacional da NFS-e respondeu HTTP ${r.status}`);
  return (j.LoteDFe || []).map((d) => ({ nsu: Number(d.NSU), chave: d.ChaveAcesso, tipo: d.TipoDocumento, xml: d.ArquivoXml ? zlib.gunzipSync(Buffer.from(d.ArquivoXml, 'base64'), { maxOutputLength: 5e6 }).toString('utf8') : '' }));
}
