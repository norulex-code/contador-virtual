// Vencimentos e obrigações acessórias por regime.
import { somarMeses, proximoUtil, utilAnterior, ultimoUtil, fimDeTrimestre, ehUtil, somarDias } from '../nucleo/datas.js';

const dia = (c, d) => `${c}-${String(d).padStart(2, '0')}`;
function diaUtil(c, n) { let d = dia(c, 1), k = 0; for (;;) { if (ehUtil(d) && ++k === n) return d; d = somarDias(d, 1); } }
export function vencimento(tipo, comp) {
  const s = somarMeses(comp, 1);
  switch (tipo) {
    case 'DAS': case 'DAS_MEI': return proximoUtil(dia(s, 20)); // Res. CGSN 140/2018, art. 40: posterga
    case 'DCTFWEB': case 'FGTS': return utilAnterior(dia(s, 20)); // antecipa
    case 'PIS': case 'COFINS': return utilAnterior(dia(s, 25));
    case 'IRPJ': case 'CSLL': return ultimoUtil(s);
    case 'CBS': case 'IBS': return ultimoUtil(s); // regime transitório de 2027 (Ato Conjunto RFB/CGIBS 15/2026): saldo estimado
    case 'ISS': return utilAnterior(dia(s, 10));
    default: throw new Error('Tipo de guia desconhecido: ' + tipo);
  }
}
/** Obrigações cujo prazo cai no mês `mes`. auto = feita pela plataforma. */
export function obrigacoesDoMes(cliente, mes) {
  const ant = somarMeses(mes, -1), m = mes.slice(5), r = cliente.regime, folha = cliente.temFolha, o = [];
  const p = (nome, prazo, auto, ref, guia) => o.push({ nome, prazo, auto: !!auto, ref, guia });
  if (r === 'MEI') { p('DAS-MEI', vencimento('DAS_MEI', ant), true, ant); if (m === '05') p('DASN-SIMEI (declaração anual)', utilAnterior(mes + '-31'), false, 'ano anterior'); }
  if (r === 'SIMPLES') { p('Declaração e guia do Simples (PGDAS-D e DAS)', vencimento('DAS', ant), true, ant); if (m === '03') p('Declaração anual do Simples (DEFIS)', utilAnterior(mes + '-31'), false, 'ano anterior'); }
  if (r === 'PRESUMIDO' || r === 'REAL') {
    if (ant < '2027-01') { p('DARF PIS e Cofins', vencimento('PIS', ant), true, ant); p('EFD-Contribuições', diaUtil(mes, 10), false, somarMeses(mes, -2)); }
    else p('CBS e IBS (saldo estimado)', vencimento('CBS', ant), false, ant);
    if (fimDeTrimestre(ant)) p('DARF IRPJ e CSLL trimestral', vencimento('IRPJ', ant), true, ant);
    p('DCTFWeb com MIT', ultimoUtil(mes), false, ant);
    if (m === '06') p('ECD', ultimoUtil(mes), false, 'ano anterior');
    if (m === '07') p('ECF', ultimoUtil(mes), false, 'ano anterior');
  }
  if (folha) { p('eSocial: fechamento da folha', utilAnterior(dia(mes, 15)), false, ant); p('Guia de INSS e IRRF (DCTFWeb)', vencimento('DCTFWEB', ant), true, ant, 'INSS'); if (cliente.temEmpregado) p('FGTS Digital', vencimento('FGTS', ant), false, ant); } // sócio com pró-labore não tem FGTS
  return o.sort((a, b) => a.prazo.localeCompare(b.prazo));
}
export const CODIGO_DARF = { PRESUMIDO: { PIS: '8109', COFINS: '2172', IRPJ: '2089', CSLL: '2372' }, REAL: { PIS: '6912', COFINS: '5856', IRPJ: '0220', CSLL: '6012' } };
