import { Button } from "@/components/ui/button";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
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
] as const;

export function InventoryToasts() {
  const dialogId = "overlay/ui-dialog/-/-/rest";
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
            <DialogContent data-component={`${dialogBase}_dialog`} className="sm:max-w-lg">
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
      </CatalogSection>
      <CatalogSection family="toast">
        {toastSamples.map(({ state, ...options }) => {
          const id = `toast/ui-toaster/${options.variant}/-/${state}`;
          return (
            <CatalogSample key={id} sampleId={id} label={`${options.variant} · ${state}`} importPath="@/hooks/use-toast" frame="inline">
              <Button
                type="button"
                variant="outline"
                data-component={`${catalogSampleComponent(id)}_trigger`}
                data-catalog-toast=""
                onClick={() => toast(options)}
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
