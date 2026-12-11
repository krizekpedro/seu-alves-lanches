import { describe, expect, it } from 'vitest';
import { BRAND_PRESETS, brandCss, brandFontsUrl, buildBrandTokens, contrast, isValidStoreSlug, slugifyStore } from './theme';

describe('marca por cliente', () => {
  it('o modelo do Seu Alves reproduz os tokens atuais', () => {
    const t = buildBrandTokens(BRAND_PRESETS['seu-alves']!.input);
    expect(t.isDark).toBe(true);
    expect(t.vars['--color-base']).toBe('#0F0F0F');
    expect(t.vars['--color-gold']).toBe('#F59E0B');
    expect(t.vars['--color-wine']).toBe('#7A1F1F');
    expect(t.vars['--color-cream']).toBe('#F5E9D7');
    expect(t.warnings).toEqual([]);
  });

  it('todos os modelos prontos passam sem aviso', () => {
    for (const p of Object.values(BRAND_PRESETS)) expect(buildBrandTokens(p.input).warnings).toEqual([]);
  });

  it('corrige texto ilegível e avisa o dono', () => {
    const t = buildBrandTokens({ primary: '#FFF59D', accent: '#7A1F1F', background: '#FFFFFF', highlight: '#EEEEEE', displayFont: 'Poppins', bodyFont: 'Inter', radius: 12 });
    expect(t.warnings.map((w) => w.campo)).toEqual(['primary', 'highlight']);
    expect(contrast(t.vars['--color-cream']!, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.vars['--color-gold-soft']!, '#FFFFFF')).toBeGreaterThanOrEqual(3);
  });

  it('avisa quando principal e apoio são quase iguais', () => {
    const t = buildBrandTokens({ ...BRAND_PRESETS['seu-alves']!.input, accent: '#F2A010' });
    expect(t.warnings.map((w) => w.campo)).toEqual(['accent']);
  });

  it('texto sobre o botão é legível', () => {
    const t = buildBrandTokens(BRAND_PRESETS['seu-alves']!.input);
    expect(t.vars['--color-on-gold']).toBe('#0F0F0F');
    expect(t.vars['--color-on-wine']).toBe('#FAFAF9');
  });

  it('gera CSS e URL de fontes', () => {
    const input = BRAND_PRESETS['acai-roxo']!.input;
    expect(brandCss(input)).toContain('--color-gold:#A855F7');
    expect(brandFontsUrl(input)).toContain('family=Fredoka');
  });

  it('subdomínio da loja', () => {
    expect(slugifyStore('Seu Alves Lanches – Vila Kosmos')).toBe('seu-alves-lanches-vila-kosmos');
    expect(isValidStoreSlug('seu-alves')).toBe(true);
    expect(isValidStoreSlug('api')).toBe(false);
    expect(isValidStoreSlug('-x')).toBe(false);
  });
});
