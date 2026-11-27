# SRMART — Campus Student Marketplace

SRMART is a campus marketplace web app and Progressive Web App (PWA) built for SRM students to buy, sell, and chat safely within the campus community.

---

## Features

- **Campus Authentication & Security**: Student sign-up/sign-in with email verification, password recovery, per-account rate limiting, and strict Row-Level Security (RLS) on Supabase.
- **Marketplace Feed & Search**: Category filtering, algorithmic ranking, price/recency sorting, delta feed sync, and Cloudflare Pages edge-cached endpoints.
- **Listing Creation, Editing & Photo Studio**:
  - Multi-photo upload (up to 5 photos) with client-side WebP compression.
  - Built-in interactive image cropping, custom sizing, and 1:1 cover-card framing.
  - Multi-tier draft persistence (`sessionStorage`, `localStorage`, and `IndexedDB`) with drag-and-drop photo reordering.
- **Product Details & Fullscreen Viewer**: Responsive gallery with pinch-to-zoom, double-tap zoom, and hardware back-button support.
- **Real-Time Private Chat**: Scoped private user/conversation Supabase Realtime channels, image sharing, unsend support, and multi-device synchronization.
- **My Space & Saved Items**: Manage active/sold listings, relist items, and track saved favorites.
- **Free-Tier Egress & Quota Optimization**: Strict column projection, paginated queries, WebSocket connection recycling on tab visibility changes, and automated 7-day sold-listing and orphan-storage cleanup workflows.

---

## Tech Stack

- **Frontend**: React 19, Vite 6, Tailwind CSS, Lucide Icons
- **Backend & Auth**: Supabase (PostgreSQL, Auth, Storage, Realtime)
- **Edge & Hosting**: Cloudflare Pages Functions (`functions/`) / Vercel (`vercel.json`)
- **Automation**: GitHub Actions (`.github/workflows/cleanup-storage.yml`)

---

## Project Structure

```text
├── functions/        # Cloudflare Pages edge API & storage proxy endpoints
├── public/           # Static assets, PWA manifest, service worker (sw.js), SEO files
├── scripts/          # Security verification, codebase audit, and storage cleanup scripts
├── src/
│   ├── components/   # Reusable UI, modals (crop, cover view, lightbox), chat drawer
│   ├── context/      # MarketplaceContext state & realtime orchestration
│   ├── hooks/        # SEO & scroll restoration hooks
│   ├── lib/          # Supabase client configuration
│   ├── pages/        # Home, Browse, ProductDetail, Publish, MySpace, Auth, Process
│   ├── services/     # Supabase API services (listings, chat, auth, saved, notifications)
│   └── utils/        # Ranking, draft storage, image compression, error handling, CDN utils
├── supabase/         # Database schema, RLS policies, triggers, and SQL migrations
├── docs/             # Subsystem documentation (CHAT_CHECKPOINT.md)
├── AGENTS.md         # Engineering guidelines & egress optimization rules
└── conservation.md   # Free-tier quota conservation architecture
```

---

## Getting Started

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your Supabase credentials:
```env
VITE_SUPABASE_URL=https://YOUR_SUPABASE_PROJECT_ID.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_PUBLIC_KEY
```

### 3. Run Development Server
```bash
npm run dev
```

---

## Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start local Vite development server |
| `npm run build` | Build production bundle into `dist/` |
| `npm run preview` | Preview the production build locally |
| `npm run test:security` | Run RLS policy verification (`scripts/verify-policies.js`) and codebase audit (`scripts/audit-codebase.js`) |
| `npm run audit` | Run static codebase security & import audit |

---

## Documentation

- [Engineering Guidelines (`AGENTS.md`)](./AGENTS.md)
- [Quota Conservation Architecture (`conservation.md`)](./conservation.md)
- [Chat Subsystem Checkpoint (`docs/CHAT_CHECKPOINT.md`)](./docs/CHAT_CHECKPOINT.md)
