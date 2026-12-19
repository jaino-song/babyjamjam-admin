"use client";

import { useRef, useState } from "react";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { InputField } from "@/components/app/v3/InputField";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToastAction } from "@/components/ui/toaster";
import { toast } from "@/hooks/use-toast";
import { demoContent } from "./demo-content";
import styles from "./demo.module.css";

const component = "mobile_catalog_demo_feedback";
const dialogs = `${component}_dialogs`;
const dialog = `${dialogs}_schedule`;
const toasts = `${component}_toasts`;
const copy = demoContent.feedback;
const { schedule, scheduleOptions } = demoContent.form;

export function DemoFeedbackScreen() {
  const [modalOpen, setModalOpen] = useState(false);
  const modalOpener = useRef<HTMLButtonElement>(null);
  const closeModal = () => {
    setModalOpen(false);
    requestAnimationFrame(() => modalOpener.current?.focus());
  };

  return (
    <section data-component={component} data-slot="screen" className={styles.screen}>
      <h1>{copy.title}</h1>
      <section data-component={dialogs} data-slot="fields" className={styles.fields}>
        <h2>{copy.dialogs}</h2>
        <div data-slot="action-row" className={styles["action-row"]}>
          <Dialog>
            <DialogTrigger asChild>
              <Button type="button" data-component={`${dialogs}_open-schedule`}>
                {copy.openDialog}
              </Button>
            </DialogTrigger>
            <DialogContent data-component={dialog} showCloseButton={false}>
              <DialogHeader data-component={`${dialog}_header`}>
                <DialogTitle data-component={`${dialog}_header_title`}>{copy.dialogTitle}</DialogTitle>
                <DialogDescription data-component={`${dialog}_header_description`}>{copy.dialogDescription}</DialogDescription>
              </DialogHeader>
              <InputField data-component={`${dialog}_date`} title={copy.dialogField} inputProps={{
                id: `${dialog}_date_control`,
                "data-component": `${dialog}_date_control`,
                type: "date",
                defaultValue: copy.date,
              }} />
              <Select defaultValue={scheduleOptions[0].value}>
                <SelectTrigger aria-label={schedule} data-component={`${dialog}_time-trigger`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-component={`${dialog}_time-options`}>
                  {scheduleOptions.map(({ value, label }) => (
                    <SelectItem key={value} value={value} data-component={`${dialog}_time-options_${value}`}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <DialogFooter data-component={`${dialog}_footer`}>
                <DialogClose asChild>
                  <Button type="button" variant="neutral" data-component={`${dialog}_footer_cancel`}>
                    {demoContent.actions.cancel}
                  </Button>
                </DialogClose>
                <DialogClose asChild>
                  <Button type="button" data-component={`${dialog}_footer_save`}>{demoContent.actions.save}</Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <Button type="button" variant="destructive" ref={modalOpener} aria-haspopup="dialog"
            data-component={`${dialogs}_open-cancellation`} onClick={() => setModalOpen(true)}>
            {copy.openModal}
          </Button>
          <MobileTwoButtonModal
            data-component={`${dialogs}_cancel-visit`}
            open={modalOpen}
            onOpenChange={(open) => { if (!open) closeModal(); }}
            onCancel={closeModal}
            onConfirm={closeModal}
            title={copy.modalTitle}
            description={copy.modalDescription}
            cancelLabel={demoContent.actions.cancel}
            confirmLabel={copy.modalConfirm}
          />
        </div>
      </section>
      <section data-component={toasts} data-slot="fields" className={styles.fields}>
        <h2>{copy.toastHeading}</h2>
        <div data-slot="action-row" className={styles["action-row"]}>
          {copy.toasts.map(({ variant, label, shortLabel, title, description }) => (
            <div key={variant} data-component={`${toasts}_${variant}`} data-slot="action-row" className={styles["action-row"]}>
              <Button type="button" size="sm" variant="outline" data-component={`${toasts}_${variant}_with-title`}
                onClick={() => toast({ variant, title, description })}>{label}</Button>
              <Button type="button" size="sm" variant="outline" data-component={`${toasts}_${variant}_without-title`}
                onClick={() => toast({ variant, description })}>{shortLabel}</Button>
            </div>
          ))}
          <Button type="button" size="sm" variant="outline" data-component={`${toasts}_with-action`}
            onClick={() => toast({
              variant: "success",
              title: copy.toasts[1].title,
              description: copy.toasts[1].description,
              action: <ToastAction data-component={`${toasts}_action`}>{copy.toastAction}</ToastAction>,
            })}>
            {copy.toastWithAction}
          </Button>
        </div>
      </section>
      <div data-component={`${component}_alerts`} data-slot="fields" className={styles.fields}>
        {copy.alerts.map(({ variant, title, description }) => {
          const base = `${component}_alerts_${variant}`;
          return (
            <Alert key={variant} variant={variant} data-component={base}
              dataComponents={{ icon: `${base}_icon`, content: `${base}_content` }}>
              <AlertTitle>{title}</AlertTitle>
              <AlertDescription>{description}</AlertDescription>
            </Alert>
          );
        })}
      </div>
    </section>
  );
}
