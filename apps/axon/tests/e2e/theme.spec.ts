import { expect, test } from '@playwright/test';
import { mockApi } from './chat-fixture';

function parseRgb(color: string): [number, number, number] {
  const parts = color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  if (!parts || parts.length < 3) throw new Error(`Unexpected color: ${color}`);
  return [parts[0], parts[1], parts[2]];
}

function contrastRatio(fg: string, bg: string): number {
  const lum = (color: string) => {
    const [r, g, b] = parseRgb(color).map(v => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const a = lum(fg), b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('外观三态切换（跟随系统 / 浅色 / 深色）生效、持久化并保持深浅色高对比度', async ({ page }, testInfo) => {
  const mock = await mockApi(page);
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    await expect(page.getByRole('textbox', { name: '发送消息' })).toBeVisible();

    // Light mode baseline (Scheme 2: Pine-Teal & Warm Stone)
    const lightTokens = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return {
        theme: document.documentElement.dataset.theme ?? null,
        surface: style.getPropertyValue('--surface').trim(),
        sidebar: style.getPropertyValue('--sidebar-bg').trim(),
        accent: style.getPropertyValue('--accent').trim(),
        text: style.getPropertyValue('--text').trim(),
      };
    });
    expect(lightTokens).toEqual({
      theme: null,
      surface: '#ffffff',
      sidebar: '#f6f7f5',
      accent: '#155e54',
      text: '#161b18',
    });

    // Send one message so both user bubble and assistant reply render cleanly for screenshots
    await page.getByRole('textbox', { name: '发送消息' }).fill('南桥站当前水位如何？');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(page.getByText('慢速').or(page.locator('.message.assistant')).first()).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('theme-light-chat.png') });

    // Open Settings and verify 3-state appearance control
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '设置', exact: true });
    await expect(dialog).toBeVisible();
    const group = dialog.getByRole('radiogroup', { name: '界面外观', exact: true });
    await expect(group.getByRole('radio', { name: '跟随系统', exact: true })).toHaveAttribute('aria-checked', 'true');

    // Switch to explicit Dark mode
    await group.getByRole('radio', { name: '深色', exact: true }).click();
    await expect(group.getByRole('radio', { name: '深色', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--surface').trim())).toBe('#1b211e');
    await expect.poll(() => page.evaluate(() => document.querySelector('meta[name="theme-color"]')?.getAttribute('content'))).toBe('#121614');
    await page.screenshot({ path: testInfo.outputPath('theme-settings-dark.png') });

    // Close settings and verify dark-mode chat readability + contrast
    await dialog.getByRole('button', { name: '关闭面板', exact: true }).click();
    const darkColors = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const sidebar = getComputedStyle(document.querySelector('.sidebar')!);
      const composer = getComputedStyle(document.querySelector('.composer')!);
      return {
        rootText: root.color,
        rootBg: root.backgroundColor,
        sidebarBg: sidebar.backgroundColor,
        composerBg: composer.backgroundColor,
        accent: root.getPropertyValue('--accent').trim(),
        accentFill: root.getPropertyValue('--accent-fill').trim(),
      };
    });
    expect(contrastRatio(darkColors.rootText, darkColors.rootBg)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(darkColors.rootText, darkColors.sidebarBg)).toBeGreaterThanOrEqual(7);
    expect(darkColors.composerBg).toBe(darkColors.rootBg);
    expect(darkColors.accent).toBe('#42bda8');
    expect(darkColors.accentFill).toBe('#197366');
    await page.screenshot({ path: testInfo.outputPath('theme-dark-chat.png') });

    // Reload preserves explicit Dark mode immediately
    await page.reload();
    await expect(page.getByRole('textbox', { name: '发送消息' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--surface').trim())).toBe('#1b211e');

    // Manual Light overrides OS dark prefers-color-scheme
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const reopened = page.getByRole('dialog', { name: '设置', exact: true }).getByRole('radiogroup', { name: '界面外观', exact: true });
    await reopened.getByRole('radio', { name: '浅色', exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--surface').trim())).toBe('#ffffff');

    // Returning to System follows emulated OS dark appearance live
    await reopened.getByRole('radio', { name: '跟随系统', exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.dataset.theme ?? null)).toBeNull();
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--surface').trim())).toBe('#1b211e');
  } finally {
    await mock.close();
  }
});
