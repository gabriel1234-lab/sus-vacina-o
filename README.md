# Caderneta Viva

Aplicação web estática (**React + Vite + Leaflet**) para consulta ao Calendário Nacional de Vacinação (2026), painel de cobertura vacinal municipal, mapa de cobertura com ranking abaixo da meta e busca de unidades de saúde próximas (CNES/SUS).

## Arquitetura

- **Frontend web (`client/`)**: página React + Leaflet publicada em qualquer hospedagem estática (GitHub Pages, Vercel, Netlify, Cloudflare Pages) ou executada localmente. Pode consultar o **Supabase** via REST (`anon` / `publishable` key) ou operar diretamente com as bases públicas agregadas em `data/`.
- **Dados incluídos (`data/` e `config/`)**:
  - `data/calendario.json`: 65 itens oficiais do Calendário Nacional de Vacinação (2026) por faixa etária (Criança, Adolescente/Jovem, Adulto, Idoso e Gestante).
  - `data/populacao_ibge.json` e `data/malha_uf.geojson`: população residente por faixa etária (IBGE Censo 2022, Tabela 9514) e malha municipal dos 92 municípios do RJ.
  - `data/vacinacao_agregada.json`: doses aplicadas agregadas por município, vacina e dose (DataSUS / TabNet PNI, 2022), sem dados individuais.
  - `data/unidades.json`: 1.995 estabelecimentos ativos do SUS (UBS/Centros de Saúde e Postos de Saúde) obtidos da API oficial do CNES (`apidadosabertos.saude.gov.br`), com coordenadas geográficas.
- **Banco de dados opcional (`supabase/schema.sql`)**: tabelas no Supabase com Row Level Security (RLS) liberada apenas para leitura pública (`SELECT`).
- **Carga de dados (`scripts/carga_dados.py`)**: script Python para consultar APIs do IBGE, terminologia RNDS e OpenDataSUS, agregar localmente descartando colunas identificáveis e enviar ao Supabase (`--supabase`).
- **Privacidade**: a data de nascimento digitada em **Minha família** é processada exclusivamente na memória do navegador e nunca é enviada ao servidor nem salva.

## Como executar localmente (ou em outro PC)

Requer **Node.js 20+** instalado:

```bash
npm install
npm run dev
```

O site abrirá em `http://localhost:3000`.

Para gerar os arquivos estáticos prontos para publicação (em `client/dist/`):

```bash
npm run build
```

> **Dica para apresentação sem instalar Node.js no PC da sala:** gere `npm run build` antes e publique `client/dist/` gratuitamente no GitHub Pages / Vercel / Netlify (para abrir só pelo link no navegador), ou sirva a pasta `client/dist/` com `python -m http.server 3000 -d client/dist`.

## Configuração opcional do Supabase

1. Crie um projeto no Supabase e execute `supabase/schema.sql` no **SQL Editor**.
2. Copie `.env.example` para `.env` e preencha `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` e (apenas para carga via Python) `SUPABASE_SERVICE_ROLE_KEY`.
3. Se `.env` não estiver presente, a aplicação utiliza automaticamente as bases locais de `data/`.

## Carga de dados (Python → Supabase)

```bash
python scripts/carga_dados.py --uf RJ --ano 2026 --fonte-api --supabase --enviar-calendario
```

## Testes

```bash
npm test
python -m unittest scripts/test_carga_dados.py
```
