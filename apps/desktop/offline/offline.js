// Preenche a tela de sem conexão com o que o app do caixa mandou na URL.
const params = new URLSearchParams(window.location.search);

function show(id, text) {
  const element = document.getElementById(id);
  if (element !== null) element.textContent = text;
}

const attempt = params.get('tentativa');
show('tentativa', attempt ? `(tentativa ${attempt})` : '');
show('tentou', params.get('tentou') || '—');
const config = params.get('config') || '';
show('origem', config ? 'Endereço configurado em' : 'É o endereço que veio com o app.');
show('config', config);

const problem = params.get('problema');
const problemElement = document.getElementById('problema');
if (problemElement !== null && problem) {
  problemElement.textContent = `Problema no endereço configurado: ${problem}`;
  problemElement.hidden = false;
}
