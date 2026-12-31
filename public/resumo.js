// Frases do resumo. Só descrevem o que aconteceu: sem elogio, sem bronca e sem sugerir tratamento.
export const PARTES = ['de madrugada (0h às 6h)', 'de manhã (6h às 12h)', 'à tarde (12h às 18h)', 'à noite (18h às 24h)'];
export const tempo = (min) => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`; };
export const comparavel = (r) => (r.anterior?.comDados ?? 0) >= 70 && r.total.comDados >= 70;
export const nomeAnterior = (dias) => (dias === 1 ? 'No dia anterior' : `Nos ${dias} dias anteriores`);

export function frases(r) {
  const t = r.total, saida = [], porDia = (p) => tempo(Math.round((p * 14.4) / 5) * 5), alta = t.alto + t.muitoAlto, baixa = t.baixo + t.muitoBaixo;
  if (t.comDados < 70) saida.push(`Há leituras em ${t.comDados || 'menos de 1'}% do período. Com menos de 70%, os números podem não representar bem o dia a dia.`);
  const fora = [alta >= 0.2 && `${porDia(alta)} acima`, baixa >= 0.2 && `${porDia(baixa)} abaixo`].filter(Boolean);
  saida.push(`${r.periodo === 1 ? 'No período' : 'Em média, por dia'}: ${porDia(t.alvo)} na faixa${fora.length ? `, ${fora.join(' e ')}` : ''}.`);
  if (comparavel(r)) saida.push(`O tempo na faixa foi de ${Math.round(t.alvo)}%. ${nomeAnterior(r.periodo)}, foi de ${Math.round(r.anterior.alvo)}%.`);
  const { n, partes } = r.episodios.baixas, m = Math.max(...partes), qual = PARTES[partes.indexOf(m)];
  if (!n) saida.push('Nenhuma baixa de 15 minutos ou mais.');
  else if (n === 1) saida.push(`Houve 1 baixa de 15 minutos ou mais, ${qual}.`);
  else saida.push(`Houve ${n} baixas de 15 minutos ou mais.${n >= 4 && m * 2 >= n ? ` ${m === n ? 'Todas' : m} começaram ${qual}.` : ''}`);
  // As três horas seguidas com mais tempo acima da faixa, se elas se destacam do resto do dia
  if (alta >= 5 && r.dias.length >= 3) {
    const h = r.faixasPorHora.map((x) => (x ? x[3] + x[4] : 0)), tres = h.map((_, i) => (h[i] + h[(i + 1) % 24] + h[(i + 2) % 24]) / 3), pico = Math.max(...tres), i = tres.indexOf(pico);
    if (pico >= 1.4 * alta) saida.push(`O horário com mais tempo acima da faixa foi entre ${i}h e ${(i + 3) % 24}h.`);
  }
  return saida;
}
