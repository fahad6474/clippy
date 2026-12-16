import { Button } from "@heroui/react";
import { useScopedT } from "@/contexts/I18nContext";
import { useBilling } from "./BillingProvider";
import { getDiscountPercent, getPlusPrice } from "./pricingOffer";

const REELO_HAS_NO_PAID_PLANS =
	import.meta.env.VITE_REELO === "1" || import.meta.env.VITE_REELO_WEB === "1";

export function UpgradeButton({
	className,
	label,
	showDiscount = true,
	truncateLabel = false,
	variant = "secondary",
	size = "sm",
}: {
	className?: string;
	label?: string;
	showDiscount?: boolean;
	truncateLabel?: boolean;
	variant?: "primary" | "secondary" | "ghost";
	size?: "sm" | "md" | "lg";
}) {
	const t = useScopedT("billing");
	const { status, catalog, openPricing } = useBilling();
	const percent = getDiscountPercent(getPlusPrice(catalog));
	const discount =
		!showDiscount || percent === null ? null : t("discount", "{{percent}}% off", { percent });
	// Reelo has no paid plans.
	if (REELO_HAS_NO_PAID_PLANS || status?.billing.plan === "pro") return null;
	const text = label ?? t("upgradeButtonLabel", "Upgrade");

	return (
		<Button
			variant={variant}
			size={size}
			className={`gap-2 bg-editor-surface text-accent hover:bg-editor-surface-alt ${className ?? ""}`}
			aria-label={[text, discount].filter(Boolean).join(", ")}
			onPress={() => openPricing()}
		>
			<span
				className={truncateLabel ? "min-w-0 truncate" : "whitespace-nowrap"}
				title={truncateLabel ? text : undefined}
			>
				{text}
			</span>
			{discount && (
				<span className="shrink-0 whitespace-nowrap rounded-full bg-danger/10 px-1.5 py-0.5 text-[10px] font-medium leading-4 text-danger">
					{discount}
				</span>
			)}
		</Button>
	);
}
