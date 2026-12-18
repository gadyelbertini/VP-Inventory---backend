const fs = require('fs');
const path = require('path');
const jsonServer = require('json-server');

const { GITHUB_TOKEN, GITHUB_USER, GITHUB_REPO } = process.env;
const BRANCH = process.env.GITHUB_BRANCH || 'dados';
const PORT = process.env.PORT || 8080;
const DB_FILE = path.join(__dirname, 'vp_db.json');
const API = `https://api.github.com/repos/${GITHUB_USER}/${GITHUB_REPO}/contents/vp_db.json`;
const SYNC = Boolean(GITHUB_TOKEN && GITHUB_USER && GITHUB_REPO);

async function github(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
    },
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error(`GitHub respondeu ${res.status}`);
  return res.json();
}

const getRemote = () => github(`${API}?ref=${BRANCH}`);

let pending = false;
let saving = null;

async function push() {
  while (pending) {
    pending = false;
    try {
      const { sha } = await getRemote();
      await github(API, {
        method: 'PUT',
        body: JSON.stringify({
          message: `Backup ${new Date().toISOString()}`,
          content: fs.readFileSync(DB_FILE).toString('base64'),
          branch: BRANCH,
          sha,
        }),
      });
      console.log('Backup enviado');
    } catch (err) {
      console.error('Falha no backup:', err.message);
    }
  }
  saving = null;
}

function backup() {
  pending = true;
  if (!saving) saving = push();
}

async function start() {
  if (SYNC) {
    // Se falhar, o servidor não sobe: evita sobrescrever o backup com dados antigos
    // A resposta "raw" funciona para arquivos grandes (a normal vem vazia acima de 1 MB)
    const res = await fetch(`${API}?ref=${BRANCH}`, {
      headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github.raw+json' },
      signal: AbortSignal.timeout(90000),
    });
    if (!res.ok) throw new Error(`GitHub respondeu ${res.status}`);
    const dados = Buffer.from(await res.arrayBuffer());
    JSON.parse(dados.toString('utf8')); // não sobe com arquivo inválido
    fs.writeFileSync(DB_FILE, dados);
    console.log(`Banco carregado da branch ${BRANCH}`);
  } else {
    console.warn('Variáveis do GitHub ausentes: backup desativado');
  }

  const server = jsonServer.create();
  server.use(jsonServer.defaults());
  server.use((req, res, next) => {
    res.on('finish', () => {
      const changed = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
      if (SYNC && changed && res.statusCode < 300) backup();
    });
    next();
  });
  const router = jsonServer.router(DB_FILE);

  // Lista leve: troca textos muito grandes (anexos em base64, por exemplo) por um aviso
  const limpar = v => {
    if (typeof v === 'string') return v.length > 1000 ? '[conteúdo grande omitido]' : v;
    if (Array.isArray(v)) return v.map(limpar);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, limpar(x)]));
    return v;
  };
  server.get('/resumo-entradas', (req, res) => {
    res.json(limpar(router.db.get('entradas').value()));
  });

  server.use(router);
  server.listen(PORT, () => console.log(`JSON Server na porta ${PORT}`));
}

process.on('SIGTERM', async () => {
  await saving;
  process.exit(0);
});

start().catch((err) => {
  console.error('Erro ao iniciar:', err.message);
  process.exit(1);
});