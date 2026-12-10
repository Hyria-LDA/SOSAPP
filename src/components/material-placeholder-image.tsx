import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { loadMaterialPatternImages } from "@/lib/material-pattern-images";
import { getMaterialPlaceholder } from "@/lib/material-placeholder";

/** For ads without uploaded photos only; catalog imagery is never moderated as a user photo. */
export function MaterialPlaceholderImage({
  padraoId,
  className = "",
  loading = "lazy",
}: {
  padraoId?: string | null;
  className?: string;
  loading?: "lazy" | "eager";
}) {
  const { data: catalogImages } = useQuery({
    queryKey: ["material-pattern-images"],
    queryFn: loadMaterialPatternImages,
    enabled: Boolean(padraoId),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  const selected = getMaterialPlaceholder(padraoId, catalogImages);
  const [failedUrl, setFailedUrl] = useState<string>();
  const placeholder = failedUrl === selected.url ? getMaterialPlaceholder() : selected;
  return (
    <div className={`relative overflow-hidden ${className}`}>
      <img
        src={placeholder.url}
        alt={placeholder.alt}
        loading={loading}
        decoding="async"
        onError={() => {
          if (placeholder.source === "pattern") setFailedUrl(placeholder.url);
        }}
        className="h-full w-full object-contain"
      />
      {placeholder.source === "pattern" && (
        <p className="absolute inset-x-0 bottom-0 bg-background/95 px-2 py-2 text-center text-xs text-muted-foreground">
          {placeholder.caption}
        </p>
      )}
    </div>
  );
}
