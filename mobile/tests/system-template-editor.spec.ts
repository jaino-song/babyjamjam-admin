import { expect, test, type Page, type Request, type Route } from '@playwright/test';

const templateFixture = {
  id: 'tpl-thanks',
  templateKey: 'THANKS',
  name: '감사',
  description: '감사 메시지',
  content: '감사합니다 {{name}}님',
  requiredVariables: [{ key: 'name', label: '이름', type: 'string', required: true }],
  updatedAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
} as const;

async function mockMessagesApproval(page: Page): Promise<void> {
  await page.route('**/api/settings/message-sender-approval', async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        approvalStatus: 'approved',
        isApproved: true,
        canRequest: true,
        senderPhone: '01012345678',
        senderPhoneFormatted: '010-1234-5678',
      }),
    });
  });
}

async function mockTemplateApi(page: Page): Promise<void> {
  await page.route('**/api/system-templates/THANKS', async (route: Route, request: Request) => {
    if (request.method() !== 'GET') {
      await route.fallback();
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(templateFixture),
    });
  });

  // 템플릿 조회는 지점 유효 경로로 전환됐다(expectedBranchId 쿼리 포함).
  await page.route('**/api/branch-system-templates/THANKS*', async (route: Route, request: Request) => {
    if (request.method() !== 'GET') {
      await route.fallback();
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(templateFixture),
    });
  });
}

async function blockUnmockedApiRequests(page: Page): Promise<void> {
  await page.route('**/api/**', async (route: Route) => {
    const pathname = new URL(route.request().url()).pathname;
    const isTemplateRequest = pathname === '/api/system-templates/THANKS'
      || pathname === '/api/branch-system-templates/THANKS';
    const isSenderApprovalRequest = pathname === '/api/settings/message-sender-approval';

    if (isTemplateRequest || isSenderApprovalRequest) {
      await route.fallback();
      return;
    }

    await route.abort('blockedbyclient');
  });
}

test.describe('System Template Detail', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await mockMessagesApproval(page);
    await mockTemplateApi(page);
    await blockUnmockedApiRequests(page);
    await page.goto('/messages/system-templates/THANKS');
    await expect(page.locator('[data-component="messages-system-template-detail"]')).toBeVisible({
      timeout: 15000,
    });
  });

  test('displays the current read-only template content and required variables', async ({ page }) => {
    await expect(page.getByText('감사', { exact: true })).toBeVisible();
    await expect(page.getByText('감사 메시지')).toBeVisible();
    await expect(page.locator('[data-component="mobile_messages_system-templates_template-key-detail_detail-panel_info-card_content"]')).toContainText(
      templateFixture.content,
    );
    await expect(page.getByText('필수 변수')).toBeVisible();
    await expect(page.getByText('이름')).toBeVisible();
  });

  test('shows the current mobile-only guidance instead of the old editor UI', async ({ page }) => {
    // Two controls carry the "상세 닫기" label — the full-bleed scrim behind the
    // sheet and the sheet's own close button. Scope to the dialog so the
    // assertion targets the visible close affordance instead of matching both.
    await expect(
      page.getByRole('dialog').getByRole('button', { name: '상세 닫기' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: '이 템플릿으로 보내기' })).toBeVisible();
    await expect(
      page.getByText('시스템 템플릿 본문 편집·버전 롤백은 데스크톱에서만 가능합니다.'),
    ).toBeVisible();
  });

  test('keeps a sole send action within the mobile footer and preserves navigation', async ({ page }) => {
    const footer = page.locator('[data-component="messages-system-template-detail-actions"]');
    const sendCta = page.getByRole('button', { name: '이 템플릿으로 보내기' });

    await expect(footer).toBeVisible();
    await expect(sendCta).toBeVisible();
    await expect(sendCta).toHaveText('이 템플릿으로 보내기');

    await expect(async () => {
      const layout = await footer.evaluate((element) => {
        const button = element.querySelector('button');
        if (!button) {
          throw new Error('Expected the template detail footer to contain a send button');
        }

        const footerRect = element.getBoundingClientRect();
        const buttonRect = button.getBoundingClientRect();
        const footerStyle = getComputedStyle(element);
        const buttonStyle = getComputedStyle(button);
        const paddingLeft = Number.parseFloat(footerStyle.paddingLeft);
        const paddingRight = Number.parseFloat(footerStyle.paddingRight);

        return {
          footerConnected: element.isConnected,
          buttonConnected: button.isConnected,
          documentClientWidth: document.documentElement.clientWidth,
          documentScrollWidth: document.documentElement.scrollWidth,
          footerLeft: footerRect.left,
          footerRight: footerRect.right,
          footerWidth: footerRect.width,
          footerHeight: footerRect.height,
          buttonLeft: buttonRect.left,
          buttonRight: buttonRect.right,
          availableWidth: footerRect.width - paddingLeft - paddingRight,
          buttonWidth: buttonRect.width,
          buttonHeight: buttonRect.height,
          buttonClientWidth: button.clientWidth,
          buttonScrollWidth: button.scrollWidth,
          gridColumn: buttonStyle.gridColumn,
        };
      });

      expect(layout.footerConnected).toBe(true);
      expect(layout.buttonConnected).toBe(true);
      expect(layout.footerWidth).toBeGreaterThan(0);
      expect(layout.footerHeight).toBeGreaterThan(0);
      expect(layout.buttonWidth).toBeGreaterThan(0);
      expect(layout.buttonHeight).toBeGreaterThan(0);
      expect(layout.documentScrollWidth).toBeLessThanOrEqual(layout.documentClientWidth);
      expect(layout.buttonScrollWidth).toBeLessThanOrEqual(layout.buttonClientWidth);
      expect(layout.gridColumn).toBe('1 / -1');
      expect(layout.buttonWidth).toBeCloseTo(layout.availableWidth, 0);
      expect(layout.buttonLeft).toBeCloseTo(layout.footerLeft + 16, 0);
      expect(layout.buttonRight).toBeCloseTo(layout.footerRight - 16, 0);
    }).toPass({ timeout: 5000 });

    await sendCta.click();
    await expect
      .poll(() => {
        const url = new URL(page.url());
        return {
          pathname: url.pathname,
          template: url.searchParams.get('template'),
          body: url.searchParams.get('body'),
        };
      })
      .toEqual({
        pathname: '/messages/new',
        template: templateFixture.templateKey,
        body: templateFixture.content,
      });
  });
});
