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
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`GitHub respondeu ${res.status}`);
  return res.json();
}

const getRemote = () => github(`${API}?ref=${BRANCH}`);

async function baixarBanco() {
  const res = await fetch(`${API}?ref=${BRANCH}`, {
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      // Formato bruto: necessário para arquivos acima de 1 MB
      Accept: 'application/vnd.github.raw+json',
    },
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`GitHub respondeu ${res.status}`);

  const texto = await res.text();
  const db = JSON.parse(texto); // falha se vier vazio ou cortado
  if (!db.entradas || !db.materiais) throw new Error('Backup incompleto');
  fs.writeFileSync(DB_FILE, texto);
}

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
    await baixarBanco();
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
  server.use(jsonServer.router(DB_FILE));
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