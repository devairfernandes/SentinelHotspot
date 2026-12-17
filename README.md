<div align="center">

# SentinelHotspot

[![Release](https://img.shields.io/github/v/release/devairfernandes/SentinelHotspot?style=for-the-badge&color=38bdf8&label=Release)](https://github.com/devairfernandes/SentinelHotspot/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-10b981?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-Fastify-818cf8?style=for-the-badge)](https://fastify.dev/)

**Portal Captive & Hotspot Marketing Multi-Tenant em Node.js (TypeScript + Fastify + SQLite) com integração IXC Soft, MikroTik RouterOS, WireGuard e redirecionamento para Avaliação no Google.**

</div>

---

## ✨ Modos de Funcionamento (configurável por empresa)

1. **Coletar Leads + Consulta IXC Soft (`leads_ixc`):**
   - Cliente ativo no IXC: **2 horas** de acesso
   - Cliente bloqueado no IXC: **1 hora** + botão **2ª Via / Pix no Financeiro**
   - Visitante (não-cliente): **1 hora** + botão **Conhecer Planos no WhatsApp**
2. **Somente Coletar Leads + Google Review (`leads_only`):** ideal para lojas, restaurantes e clínicas sem ERP.
3. **Apenas Avaliação no Google (`google_review_only`):** conexão em 1 clique sem formulário de lead, liberando o Wi-Fi e redirecionando direto para a avaliação no Google.

---

## 🧭 Rotas Principais

- **Portal Padrão:** `/portal` (ou `/p/:slug` para cada empresa cliente)
- **Painel da Empresa:** `/admin` (ou `/t/:slug/admin`)
  - `/admin` → KPIs, Leads, filtro por tipo/mês, exclusão e exportação CSV
  - `/admin/settings` → Modo do portal, Logo, IXC Soft, WhatsApp, Tempos e Roteadores MikroTik
  - `/admin/guide` → Guia passo a passo de configuração por tipo de roteador
- **Super Admin (Revenda):** `/superadmin` (cadastro, pausa/ativação e gestão de clientes)

---

## 🚀 Instalação Local (Windows)

1. Instale o **Node.js LTS** (`https://nodejs.org`).
2. Dê dois cliques em **`instalar-windows.bat`**.
3. Dê dois cliques em **`iniciar-windows.bat`** e acesse `http://localhost:3000/admin` para configurar tudo pela interface web.

## 🐳 Instalação via Docker

```bash
docker-compose up -d --build
```

Os dados ficam persistidos em `./data` e as logos em `./Imagens`.

---

## 📄 Licença

Distribuído sob a licença **MIT**. Veja [`LICENSE`](./LICENSE).

---

## Apoie o projeto ☕

Se o **SentinelHotspot** te ajudou ou economizou tempo, considere apoiar a evolução contínua do projeto via **PIX**:

<p align="left">
  <img src="./assets/pix-qr.png" alt="QR Code PIX — contato@sentineldns.net" width="210" />
</p>

- **Chave PIX (e-mail):** `contato@sentineldns.net`
- **Favorecido:** Devair Fernandes

**PIX Copia e Cola:**

```text
00020126660014br.gov.bcb.pix0123contato@sentineldns.net0217Apoio Open Source5204000053039865802BR5916DEVAIR FERNANDES6006BRASIL62070503***6304E6AC
```
