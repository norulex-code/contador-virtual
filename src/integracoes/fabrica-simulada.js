// Liga o Integra Contador simulado ao cálculo da própria plataforma. Por isso, no modo simulado, a conferência
// "nosso cálculo x cálculo da Receita" sempre bate: ela só tem valor de prova em produção.
import { SerproSimulado } from './simulado.js';
import { Receita } from './receita.js';
import { criarDados } from '../automacao/dados.js';
export function receitaSimulada(db) {
  const d = criarDados(db), de = (cnpj) => d.cliente(db.um('SELECT id FROM clientes WHERE cnpj = ?', cnpj).id);
  const api = new SerproSimulado({ db, calcular: (cnpj, p) => d.calcular(de(cnpj), `${String(p.pa).slice(0, 4)}-${String(p.pa).slice(4)}`).tributos, calcularMei: (cnpj, comp) => d.calcular(de(cnpj), comp).total });
  return new Receita(api);
}
