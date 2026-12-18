import { useState } from "react";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { ToastAction } from "@/components/ui/toaster";
import { toast } from "@/hooks/use-toast";
import { CatalogSample, CatalogSection, catalogSampleComponent } from "../CatalogSection";
import { catalogCopy as copy } from "../catalog-sample-content";

const toastSamples = [
  { variant: "default", state: "title-only", title: copy.toastTitle },
  { variant: "default", state: "with-description", title: copy.toastTitle, description: copy.toastDescription },
  { variant: "default", state: "description-only", description: copy.toastDescription },
  { variant: "success", state: "title-only", title: copy.toastSuccess },
  { variant: "success", state: "with-description", title: copy.toastSuccess, description: copy.toastDescription },
  { variant: "success", state: "description-only", description: copy.toastDescription },
  { variant: "destructive", state: "title-only", title: copy.toastError },
  { variant: "destructive", state: "with-description", title: copy.toastError, description: copy.toastErrorDescription },
  { variant: "destructive", state: "description-only", description: copy.toastErrorDescription },
  { variant: "default", state: "long-title", title: copy.toastLongTitle },
  { variant: "success", state: "with-action", title: copy.toastSuccess },
] as const;

function TwoButtonModalExample({ base }: { base: string }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  return (
    <>
      <Button
        type="button"
        variant="outline"
        data-component={`${base}_trigger`}
        data-catalog-opener=""
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {copy.modalOpen}
      </Button>
      <MobileTwoButtonModal
        data-component={`${base}_dialog`}
        open={open}
        onOpenChange={setOpen}
        onCancel={close}
        onConfirm={close}
        title={copy.dialogTitle}
        description={copy.dialogDescription}
        cancelLabel={copy.cancel}
        confirmLabel={copy.confirm}
      />
    </>
  );
}

export function InventoryToasts() {
  const dialogId = "overlay/ui-dialog/-/-/rest";
  const modalId = "overlay/app-ui-mobile-two-button-modal/-/-/rest";
  const dialogBase = catalogSampleComponent(dialogId);
  return (
    <>
      <CatalogSection family="overlay">
        <CatalogSample sampleId={dialogId} label="Dialog" importPath="@/components/ui/dialog" frame="inline">
          <Dialog>
            <DialogTrigger asChild>
              <Button type="button" variant="outline" data-component={`${dialogBase}_trigger`} data-catalog-opener="">
                {copy.dialogOpen}
              </Button>
            </DialogTrigger>
            <DialogContent data-component={`${dialogBase}_dialog`}>
              <DialogHeader data-component={`${dialogBase}_dialog_header`}>
                <DialogTitle data-component={`${dialogBase}_dialog_header_title`}>{copy.dialogTitle}</DialogTitle>
                <DialogDescription data-component={`${dialogBase}_dialog_header_description`}>
                  {copy.dialogDescription}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter data-component={`${dialogBase}_dialog_footer`}>
                <DialogClose asChild>
                  <Button type="button" variant="neutral" data-component={`${dialogBase}_dialog_footer_close`}>
                    {copy.dialogClose}
                  </Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </CatalogSample>
        <CatalogSample
          sampleId={modalId}
          label="MobileTwoButtonModal"
          importPath="@/components/app/ui/MobileTwoButtonModal"
          frame="inline"
        >
          <TwoButtonModalExample base={catalogSampleComponent(modalId)} />
        </CatalogSample>
      </CatalogSection>
      <CatalogSection family="toast">
        {toastSamples.map(({ state, ...options }) => {
          const id = `toast/ui-toaster/${options.variant}/-/${state}`;
          const base = catalogSampleComponent(id);
          return (
            <CatalogSample key={id} sampleId={id} label={`${options.variant} · ${state}`} importPath="@/hooks/use-toast" frame="inline">
              <Button
                type="button"
                variant="outline"
                data-component={`${base}_trigger`}
                data-catalog-toast=""
                onClick={() => toast(state === "with-action" ? {
                  ...options,
                  action: <ToastAction data-component={`${base}_action`}>{copy.toastAction}</ToastAction>,
                } : options)}
              >
                {copy.toastButton}
              </Button>
            </CatalogSample>
          );
        })}
      </CatalogSection>
    </>
  );
}
