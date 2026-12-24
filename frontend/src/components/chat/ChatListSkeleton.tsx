import { useTranslation } from "react-i18next";

// Skeleton rows keep the list geometry stable during the first sync while
// giving a clearer visual rhythm than a lone centered spinner.
export function ChatListSkeleton() {
	const { t } = useTranslation();
	return (
		<div role="status" aria-label={t("chat.loading")}>
			{[0, 1, 2, 3].map((index) => (
				<div
					key={index}
					style={{
						display: "flex",
						alignItems: "center",
						gap: 10,
						padding: "10px 12px",
					}}
				>
					<div
						className="fc-skeleton"
						style={{ width: 40, height: 40, borderRadius: "50%" }}
					/>
					<div style={{ flex: 1, display: "grid", gap: 6 }}>
						<div className="fc-skeleton" style={{ height: 12, width: "45%" }} />
						<div className="fc-skeleton" style={{ height: 10, width: "75%" }} />
					</div>
				</div>
			))}
		</div>
	);
}
