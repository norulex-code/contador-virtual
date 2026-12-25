// Sugestão de enquadramento pelo CNAE. É só ponto de partida: alguém confirma antes da primeira declaração, salvo em enquadramentoCerto.
const R = (re, anexo, presuncao, nota, trat) => ({ re, anexo, presuncao, nota, trat });
const REGRAS = [
  R(/^6911701/, 'IV', 'SERVICOS', 'Advocacia'),
  R(/^691/, 'FATOR_R', 'SERVICOS', 'Atividade jurídica que não é advocacia: confirme o anexo'),
  R(/^692/, 'III', 'SERVICOS', 'Contabilidade: verificar ISS fixo'),
  R(/^(8111|8121|8122|8129|8011|8012|8130)/, 'IV', 'SERVICOS', 'Limpeza, conservação, vigilância e paisagismo'),
  R(/^4(1|2|3)/, 'IV', 'SERVICOS', 'Construção civil: verificar obra x serviço e fornecimento de material'),
  R(/^4520/, 'III', 'SERVICOS', 'Oficina: peças vendidas vão no Anexo I'),
  R(/^461/, 'FATOR_R', 'SERVICOS', 'Representação comercial'),
  R(/^4(5|6|7)/, 'I', 'COMERCIO', 'Comércio: verificar ICMS-ST e monofásicos'),
  R(/^56/, 'I', 'COMERCIO', 'Alimentação: verificar monofásicos'),
  R(/^4(93|94|95)|^50|^51/, 'III', 'COMERCIO', 'Transporte de cargas: ICMS no lugar do ISS quando intermunicipal', 'TRANSPORTE'),
  R(/^(33|953)/, 'III', 'SERVICOS', 'Manutenção e reparação'),
  R(/^(1[0-9]|2[0-9]|3[0-2])/, 'II', 'COMERCIO', 'Indústria'),
  R(/^77/, 'III', 'SERVICOS', 'Locação de bens móveis, sem ISS', 'LOCACAO'),
  R(/^(62|631|582)/, 'FATOR_R', 'SERVICOS', 'Tecnologia e software'),
  R(/^(7[0-4]|66(?!2)|6(8[0-3])|75|829|85(?:92|93)|9313|86|749)/, 'FATOR_R', 'SERVICOS', 'Atividade intelectual, técnica ou de saúde'),
  R(/^(85|662|79|80|82|96|95|55|59|60|61|90|93|53|52)/, 'III', 'SERVICOS', 'Serviços do Anexo III'),
];
/** Enquadramento que a lei fixa sem depender de mais nada, e por isso dispensa confirmação: advocacia no Simples é sempre Anexo IV (LC 123/2006, art. 18, § 5º-C, VII). */
export const enquadramentoCerto = (c) => c.regime === 'SIMPLES' && String(c.cnae) === '6911701' && c.config.anexo === 'IV' && !(c.config.tratamentos || []).length;
const COMERCIO_MEI = /^4[5-7]|^56|^1|^2|^3[0-2]/;
export function sugerirPorCnae(cnae) {
  const c = String(cnae || '').replace(/\D/g, '').padStart(7, '0');
  const r = REGRAS.find((x) => x.re.test(c));
  return { anexo: r?.anexo || 'III', presuncao: r?.presuncao || 'SERVICOS', tratamentos: r?.trat ? [r.trat] : [], nota: r?.nota || 'CNAE sem regra específica: confirme o anexo', certeza: r ? 'media' : 'baixa',
    mei: COMERCIO_MEI.test(c) && !/^4520/.test(c) ? 'COMERCIO' : 'SERVICO', caminhoneiro: /^4930/.test(c) };
}
