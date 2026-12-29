"use client";

import { ArrowLeft, Monitor } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ContentPaper } from "@/components/app/root/content-paper";
import styles from "@/components/app/messages/MessagePermissionPending.module.css";

export default function NewTemplatePage() {
  const base = "mobile_messages_templates_new_page";
  const paperBase = `${base}_content_paper`;
  return (
    <div data-component={base} className={styles.newTemplate} data-slot="new-template">
      <section
        data-component={`${base}_content`}
        className="mx-auto px-4 py-6 sm:px-6 sm:py-8 md:px-12"
      >
        <div data-component={`${base}_content_nav`} className="mb-4">
          <Button data-component={`${base}_content_nav_back`} variant="ghost" size="icon" asChild>
            <Link href="/messages/templates" aria-label="템플릿 목록으로 돌아가기">
              <ArrowLeft aria-hidden="true" className="h-6 w-6" />
            </Link>
          </Button>
        </div>

        <ContentPaper
          data-component={paperBase}
          data-source-component="ContentPaper"
          title="템플릿 생성"
          subtitle="템플릿 생성은 데스크톱에서만 가능합니다"
          disableAnimation
        >
          <div className={styles.desktopOnly} data-slot="desktop-only" data-component={`${paperBase}_desktop-only`}>
            <div className={styles.desktopIcon} data-slot="desktop-icon" data-component={`${paperBase}_desktop-only_icon`}>
              <Monitor aria-hidden="true" className="h-6 w-6" />
            </div>
            <div className="space-y-1">
              <p className={styles.desktopTitle} data-slot="desktop-title" data-component={`${paperBase}_desktop-only_title`}>데스크톱에서 작성하세요</p>
              <p>
                모바일에서는 템플릿 보기와 발송만 지원합니다. 새 템플릿은 데스크톱에서 충분한 입력 공간과
                미리보기 환경에서 작성하는 것을 권장합니다.
              </p>
            </div>
            <Button data-component={`${paperBase}_desktop-only_back`} asChild>
              <Link href="/messages/templates">템플릿 목록으로</Link>
            </Button>
          </div>
        </ContentPaper>
      </section>
    </div>
  );
}
