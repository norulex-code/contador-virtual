// Dados públicos do CNPJ. BrasilAPI como fonte principal e publica.cnpj.ws como reserva.
import { pedir, json } from './http.js';
import { ErroHttp } from '../nucleo/erro.js';

export function deBrasilApi(j) {
  return { razao: j.razao_social, fantasia: j.nome_fantasia || null, uf: j.uf, municipio: j.municipio, cod_ibge: String(j.codigo_municipio_ibge || '') || null, cod_tom: String(j.codigo_municipio || '') || null,
    inicio_atividade: j.data_inicio_atividade, cnae: String(j.cnae_fiscal || '').padStart(7, '0'), cnae_descricao: j.cnae_fiscal_descricao,
    cnaes: (j.cnaes_secundarios || []).filter((c) => Number(c.codigo)).map((c) => ({ codigo: String(c.codigo).padStart(7, '0'), descricao: c.descricao })),
    situacao_cadastral: j.descricao_situacao_cadastral, email: j.email || null, simples: j.opcao_pelo_simples, mei: j.opcao_pelo_mei,
    endereco: { municipio: String(j.codigo_municipio_ibge || ''), cep: String(j.cep || '').replace(/\D/g, ''), logradouro: [j.descricao_tipo_de_logradouro, j.logradouro].filter(Boolean).join(' '), numero: j.numero || '', complemento: j.complemento || '', bairro: j.bairro || '' } };
}
export function deCnpjWs(j) {
  const e = j.estabelecimento || {};
  return { razao: j.razao_social, fantasia: e.nome_fantasia || null, uf: e.estado?.sigla, municipio: e.cidade?.nome, cod_ibge: String(e.cidade?.ibge_id || '') || null, cod_tom: String(e.cidade?.siafi_id || '') || null,
    inicio_atividade: e.data_inicio_atividade, cnae: String(e.atividade_principal?.id || '').padStart(7, '0'), cnae_descricao: e.atividade_principal?.descricao,
    cnaes: (e.atividades_secundarias || []).map((c) => ({ codigo: String(c.id), descricao: c.descricao })), situacao_cadastral: e.situacao_cadastral, email: e.email || null,
    simples: j.simples ? j.simples.simples === 'Sim' : null, mei: j.simples ? j.simples.mei === 'Sim' : null,
    endereco: { municipio: String(e.cidade?.ibge_id || ''), cep: String(e.cep || '').replace(/\D/g, ''), logradouro: [e.tipo_logradouro, e.logradouro].filter(Boolean).join(' '), numero: e.numero || '', complemento: e.complemento || '', bairro: e.bairro || '' } };
}
/** MEI e Simples saem do cadastro. Presumido x Real não é informação pública: fica INDEFINIDO até alguém escolher. */
export const regimeDoCadastro = (c) => (c.mei ? 'MEI' : c.simples ? 'SIMPLES' : 'INDEFINIDO');
export async function consultarCnpj(cnpj) {
  const erros = [];
  for (const [url, ler] of [[`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`, deBrasilApi], [`https://publica.cnpj.ws/cnpj/${cnpj}`, deCnpjWs]]) {
    try {
      const r = await pedir(url, { limite: 15_000, cabecalhos: { 'user-agent': 'contador-pessoal' } });
      if (r.status === 404) { erros.push('não encontrado'); continue; }
      const j = json(r.corpo);
      if (r.status === 200 && j?.razao_social) return ler(j);
      erros.push(`HTTP ${r.status}`);
    } catch (e) { erros.push(e.message); }
  }
  if (erros.every((e) => e === 'não encontrado')) throw new ErroHttp(404, 'CNPJ não encontrado na base pública da Receita');
  throw new ErroHttp(502, 'Não foi possível consultar o CNPJ agora: ' + erros.join('; '));
}
