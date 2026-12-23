// Lista nacional de serviços da NFS-e (Anexo I do Sistema Nacional): [código, descrição, incidência do ISS, grupo exigido].
// EP: município da empresa; LP: onde o serviço é prestado; ET: município do cliente.
import { readFileSync } from 'node:fs';
const LISTA = JSON.parse(readFileSync(new URL('./servicos.json', import.meta.url), 'utf8')).map(([codigo, descricao, incidencia, grupo]) => ({ codigo, descricao, incidencia, grupo: grupo || null }));
const POR = new Map(LISTA.map((s) => [s.codigo, s]));
/** Obras e eventos exigem dados próprios na nota, que a plataforma ainda não preenche. */
export const servicosEmitiveis = LISTA.filter((s) => !s.grupo && s.codigo !== '990101');
export const servico = (codigo) => POR.get(codigo) || null;
