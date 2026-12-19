"use client";

import { CalendarDays, Pencil, User } from "lucide-react";
import {
  InfoCard as SheetInfoCard,
  InfoRow as SheetInfoRow,
  MobileDetailHeader,
  MobileDetailPage,
  MobileDetailStack,
} from "@/components/app/mobile-redesign/detail-sheet";
import { ClientLikeRow, ListCard } from "@/components/app/mobile-redesign/primitives";
import { InfoCard } from "@/components/app/v3/InfoCard";
import { InfoRow } from "@/components/app/v3/InfoRow";
import { DEFAULT_QUICK_ACTION_COLORS, QuickActionButton } from "@/components/app/v3/QuickActionButton";
import { StatMini } from "@/components/app/v3/StatMini";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { DemoMark } from "./DemoMark";
import { demoContent } from "./demo-content";
import styles from "./demo.module.css";

const component = "mobile_catalog_demo_detail";
const stack = `${component}_sheet`;
const list = `${stack}_stack_list-page_customers`;
const body = `${stack}_stack_detail-page_body`;
const copy = demoContent.detail;
const [customer] = demoContent.list.rows;

export function DemoDetailScreen() {
  return (
    <section data-component={component} data-slot="screen" className={styles.screen}>
      <h1>{copy.title}</h1>
      <p>{copy.note}</p>
      <MobileDetailStack
        data-component={stack}
        name="catalog-demo"
        isOpen
        onClose={() => {}}
        closeLabel={copy.close}
        sectionClassName="relative flex h-[560px] min-h-0 flex-col overflow-hidden"
        sheetTitle={copy.title}
        list={
          <div className="shell-content">
            <ListCard data-component={list} title={demoContent.list.title} filters={[]} loadMore={false}>
              {demoContent.list.rows.map((row, index) => (
                <ClientLikeRow key={row.name} data-component={`${list}_body_row-${index + 1}`} row={row} />
              ))}
            </ListCard>
          </div>
        }
      >
        <MobileDetailPage data-component={body} name="catalog-demo">
          <MobileDetailHeader data-component={`${body}_header`} name="catalog-demo" title={customer.name}
            avatar={<User size={22} strokeWidth={2} aria-hidden="true" />}
            badges={[{ label: customer.badge, tone: customer.badgeTone }]} />
          <SheetInfoCard data-component={`${body}_customer`} title={copy.customer}>
            <SheetInfoRow data-component={`${body}_customer_name`} label={copy.name} value={customer.name} />
            <SheetInfoRow data-component={`${body}_customer_phone`} label={copy.phone} value={copy.phoneValue} />
            <SheetInfoRow data-component={`${body}_customer_location`} label={copy.location} value={customer.meta} />
          </SheetInfoCard>
          <DemoMark kind="content-card">
            <InfoCard data-component={`${body}_schedule`} title={copy.schedule}>
              <InfoRow data-component={`${body}_schedule_date`} label={copy.schedule} value={copy.date} />
            </InfoCard>
          </DemoMark>
          <StatMini data-component={`${body}_visits`} icon={CalendarDays} value={copy.visitCount} label={copy.visits} />
          <div data-component={`${body}_actions`} data-slot="stat-row" className={styles["stat-row"]}>
            <QuickActionButton data-component={`${body}_actions_edit`} href="/catalog/demo/form"
              label={copy.edit} icon={Pencil} />
            <QuickActionButton data-component={`${body}_actions_feedback`} href="/catalog/demo/feedback"
              label={copy.feedback} icon={CalendarDays} color={DEFAULT_QUICK_ACTION_COLORS[1]} />
          </div>
          <Alert variant="info" data-component={`${body}_notice`}
            dataComponents={{ icon: `${body}_notice_icon`, content: `${body}_notice_content` }}>
            <AlertTitle>{copy.noticeTitle}</AlertTitle>
            <AlertDescription>{copy.notice}</AlertDescription>
          </Alert>
          <InfoRow data-component={`${body}_reference`} label={copy.reference}
            value={<span className="font-mono">{copy.referenceValue}</span>} />
        </MobileDetailPage>
      </MobileDetailStack>
    </section>
  );
}
