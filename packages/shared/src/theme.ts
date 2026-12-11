// Marca por cliente (tenant): o dono escolhe poucas cores e fontes; o sistema
// deriva o resto dos tokens, garante contraste legível e gera as variáveis CSS
// usadas pelo cardápio, painel, app do dono, KDS e telas do funcionário.
import { z } from 'zod';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Cor no formato #RRGGBB');

/** Fontes liberadas (Google Fonts, carregadas sob demanda). Lista fechada evita fonte ilegível. */
export const BRAND_FONTS = {
  display: ['Plus Jakarta Sans', 'Poppins', 'Montserrat', 'Bebas Neue', 'Oswald', 'Fredoka', 'Playfair Display', 'Inter'],
  body: ['Inter', 'Roboto', 'Open Sans', 'Nunito', 'Lato'],
} as const;

export const brandInputSchema = z.object({
  /** Cor principal: botões, destaques, preço. */
  primary: hex,
  /** Cor de apoio: selos, etiquetas, faixas. */
  accent: hex,
  /** Fundo das telas. */
  background: hex,
  /** Cor clara de texto/realce sobre o fundo (ex.: creme). */
  highlight: hex,
  displayFont: z.enum(BRAND_FONTS.display),
  bodyFont: z.enum(BRAND_FONTS.body),
  /** Arredondamento dos cartões e botões, em px. */
  radius: z.number().int().min(0).max(24).default(14),
});
export type BrandInput = z.infer<typeof brandInputSchema>;

/** Modelos prontos. O primeiro é a marca do Seu Alves, primeiro cliente. */
export const BRAND_PRESETS: Record<string, { label: string; input: BrandInput }> = {
  'seu-alves': {
    label: 'Seu Alves Lanches',
    input: { primary: '#F59E0B', accent: '#7A1F1F', background: '#0F0F0F', highlight: '#F5E9D7', displayFont: 'Plus Jakarta Sans', bodyFont: 'Inter', radius: 14 },
  },
  'pizzaria-clara': {
    label: 'Pizzaria (claro)',
    input: { primary: '#C2410C', accent: '#15803D', background: '#FFFBF5', highlight: '#1C1917', displayFont: 'Playfair Display', bodyFont: 'Lato', radius: 10 },
  },
  'acai-roxo': {
    label: 'Açaí',
    input: { primary: '#A855F7', accent: '#22C55E', background: '#1A1025', highlight: '#F5F3FF', displayFont: 'Fredoka', bodyFont: 'Nunito', radius: 20 },
  },
  'sushi-minimal': {
    label: 'Japonês',
    input: { primary: '#DC2626', accent: '#0F172A', background: '#FAFAFA', highlight: '#0A0A0A', displayFont: 'Montserrat', bodyFont: 'Inter', radius: 6 },
  },
};

type Rgb = [number, number, number];

function toRgb(h: string): Rgb {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function toHex([r, g, b]: Rgb): string {
  return '#' + [r, g, b].map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** Mistura duas cores; t=0 devolve a, t=1 devolve b. */
export function mix(a: string, b: string, t: number): string {
  const x = toRgb(a), y = toRgb(b);
  return toHex([0, 1, 2].map((i) => x[i]! + (y[i]! - x[i]!) * t) as Rgb);
}

/** Luminância relativa (WCAG 2.x). */
export function luminance(h: string): number {
  const [r, g, b] = toRgb(h).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contraste entre duas cores, de 1 a 21. Texto normal pede ≥ 4,5. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Distância entre cores (0 a ~441); abaixo de ~60 o olho mal distingue. */
export function distance(a: string, b: string): number {
  const x = toRgb(a), y = toRgb(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** Texto legível (quase preto ou quase branco) sobre uma cor. */
export function readableOn(bg: string): string {
  return contrast(bg, '#0F0F0F') >= contrast(bg, '#FAFAF9') ? '#0F0F0F' : '#FAFAF9';
}

/** Escurece ou clareia `fg` até ter o contraste mínimo sobre `bg`. */
export function ensureContrast(fg: string, bg: string, min = 4.5): string {
  if (contrast(fg, bg) >= min) return fg;
  const target = luminance(bg) > 0.4 ? '#000000' : '#FFFFFF';
  for (let t = 0.05; t <= 1; t += 0.05) {
    const c = mix(fg, target, t);
    if (contrast(c, bg) >= min) return c;
  }
  return target === '#000000' ? '#0F0F0F' : '#FAFAF9';
}

export interface BrandWarning {
  campo: keyof BrandInput;
  mensagem: string;
}

export interface BrandTokens {
  isDark: boolean;
  vars: Record<string, string>;
  warnings: BrandWarning[];
}

/** Gera todos os tokens a partir das escolhas do dono. */
export function buildBrandTokens(raw: BrandInput): BrandTokens {
  const b = brandInputSchema.parse(raw);
  const isDark = luminance(b.background) < 0.2;
  const ink = isDark ? '#FAFAF9' : '#18181B';
  const surface = isDark ? mix(b.background, '#FFFFFF', 0.06) : mix(b.background, '#000000', 0.03);
  const surface2 = isDark ? mix(b.background, '#FFFFFF', 0.1) : mix(b.background, '#000000', 0.06);
  const warnings: BrandWarning[] = [];

  const primaryText = ensureContrast(b.primary, b.background, 3);
  if (primaryText !== b.primary) {
    warnings.push({ campo: 'primary', mensagem: 'A cor principal some no fundo. Ajustamos o tom dos textos destacados para ficar legível.' });
  }
  const highlight = ensureContrast(b.highlight, b.background, 4.5);
  if (highlight !== b.highlight) {
    warnings.push({ campo: 'highlight', mensagem: 'O texto de realce ficou com pouco contraste. Usamos um tom ajustado.' });
  }
  if (distance(b.primary, b.accent) < 60) {
    warnings.push({ campo: 'accent', mensagem: 'Cor principal e de apoio estão parecidas demais; os selos podem se confundir com os botões.' });
  }

  return {
    isDark,
    warnings,
    vars: {
      '--color-base': b.background,
      '--color-surface': surface,
      '--color-surface2': surface2,
      '--color-ink': ink,
      '--color-muted': mix(ink, b.background, 0.4),
      '--color-gold': b.primary,
      '--color-gold-soft': primaryText === b.primary ? mix(b.primary, isDark ? '#FFFFFF' : '#000000', 0.15) : primaryText,
      '--color-gold-deep': mix(b.primary, '#000000', 0.15),
      '--color-on-gold': readableOn(b.primary),
      '--color-wine': b.accent,
      '--color-wine-deep': mix(b.accent, '#000000', 0.25),
      '--color-on-wine': readableOn(b.accent),
      '--color-cream': highlight,
      '--color-cream-deep': mix(highlight, b.background, 0.15),
      '--color-ch-cardapio': b.primary,
      '--font-display': `"${b.displayFont}", "${b.bodyFont}", sans-serif`,
      '--font-sans': `"${b.bodyFont}", system-ui, sans-serif`,
      '--radius': `${b.radius}px`,
    },
  };
}

/** CSS pronto para injetar no <head> (servidor ou PWA). */
export function brandCss(raw: BrandInput, selector = ':root'): string {
  const { vars } = buildBrandTokens(raw);
  return `${selector}{${Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(';')}}`;
}

/** URL do Google Fonts com só as fontes escolhidas. */
export function brandFontsUrl(raw: Pick<BrandInput, 'displayFont' | 'bodyFont'>): string {
  const fams = [...new Set([raw.displayFont, raw.bodyFont])]
    .map((f) => `family=${f.replace(/ /g, '+')}:wght@400;600;700;800`)
    .join('&');
  return `https://fonts.googleapis.com/css2?${fams}&display=swap`;
}

/** Subdomínio da loja: minúsculas, números e hífen; sem nomes reservados. */
const RESERVED = new Set(['www', 'app', 'api', 'admin', 'painel', 'suporte', 'status', 'mail', 'agencia', 'plataforma']);
export function slugifyStore(name: string): string {
  return name
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 40);
}
export function isValidStoreSlug(slug: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(slug) && !RESERVED.has(slug);
}
