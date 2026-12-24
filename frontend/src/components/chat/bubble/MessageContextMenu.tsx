import { Alert, Button, Group, Menu, Modal, Stack, Text } from "@mantine/core";
import {
	Ban,
	Copy,
	CornerUpLeft,
	Forward,
	MessageCircle,
	Pencil,
	Pin,
	PinOff,
	RotateCcw,
	SquareDashedMousePointer,
	SquareX,
	Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useReducedMotion } from "../../../hooks/useReducedMotion.ts";

interface Props {
	opened: boolean;
	position: { x: number; y: number };
	canEdit: boolean;
	canDelete: boolean;
	canSelect: boolean;
	canCancelSend: boolean;
	canReply: boolean;
	canCreateThread: boolean;
	canPin: boolean;
	isPinned: boolean;
	canBlock: boolean;
	canForward: boolean;
	hasText: boolean;
	hasImage: boolean;
	status?: "sent" | "queued" | "failed";
	onCopy: () => void;
	onEdit: () => void;
	onRetry: () => void | Promise<void>;
	onCancelSend: () => void;
	onReply: () => void;
	onCreateThread: () => void;
	onPin: () => void;
	onBlock: () => void;
	onForward: () => void;
	onDelete: () => void | Promise<void>;
	onSelect: () => void;
	onClose: () => void;
	menuRef: React.RefObject<HTMLDivElement | null>;
	firstMenuItemRef: React.RefObject<HTMLButtonElement | null>;
}

function DeleteMessageDialog({
	opened,
	deleting,
	error,
	onCancel,
	onDelete,
}: {
	opened: boolean;
	deleting: boolean;
	error: string | null;
	onCancel: () => void;
	onDelete: () => Promise<void> | void;
}) {
	const { t } = useTranslation();
	return (
		<Modal
			opened={opened}
			onClose={onCancel}
			title={t("message.deleteTitle")}
			centered
			size="sm"
		>
			<Stack gap="md">
				<Text size="sm">{t("message.deleteConfirm")}</Text>
				{error !== null && <Alert color="red">{error}</Alert>}
				<Group justify="flex-end">
					<Button variant="default" disabled={deleting} onClick={onCancel}>
						{t("input.cancel")}
					</Button>
					<Button
						color="red"
						loading={deleting}
						onClick={() => {
							void Promise.resolve(onDelete()).finally(() => {});
						}}
					>
						{t("message.delete")}
					</Button>
				</Group>
			</Stack>
		</Modal>
	);
}

// The menu keeps the item order and the focus wiring in one place; the
// extracted dialog already carries the delete flow.
// eslint-disable-next-line max-lines-per-function -- one menu with its item conditions
export function MessageContextMenu({
	opened,
	position,
	canEdit,
	canDelete,
	canSelect,
	canCancelSend,
	canReply,
	canCreateThread,
	canPin,
	isPinned,
	canBlock,
	canForward,
	hasText,
	hasImage,
	status,
	onCopy,
	onEdit,
	onRetry,
	onCancelSend,
	onReply,
	onCreateThread,
	onPin,
	onBlock,
	onForward,
	onDelete,
	onSelect,
	onClose,
	menuRef,
	firstMenuItemRef,
}: Props) {
	const { t } = useTranslation();
	const reducedMotion = useReducedMotion();
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const openerRef = useRef<HTMLElement | null>(null);

	useEffect(() => {
		if (!opened) {
			const opener = openerRef.current;
			openerRef.current = null;
			if (opener?.isConnected) opener.focus();
			return;
		}
		if (document.activeElement instanceof HTMLElement) {
			openerRef.current = document.activeElement;
		}
		const timer = window.setTimeout(() => {
			firstMenuItemRef.current?.focus();
		}, 10);
		return () => window.clearTimeout(timer);
	}, [opened, firstMenuItemRef]);

	// The focus target must be the first item that is actually rendered. Danger
	// actions live in the last group, so the order here mirrors the JSX below.
	const firstShownIndex = [
		hasText || hasImage,
		canEdit,
		canCancelSend,
		status === "failed",
		canReply,
		canCreateThread,
		canForward,
		canPin,
		canSelect,
		canBlock,
		canDelete,
	].indexOf(true);
	return (
		<>
			<Menu
				opened={opened}
				onClose={onClose}
				withinPortal
				closeOnItemClick={false}
				transitionProps={{
					transition: "pop",
					duration: reducedMotion ? 0 : 120,
				}}
			>
				<Menu.Target>
					<div
						ref={menuRef}
						style={{
							position: "fixed",
							left: position.x,
							top: position.y,
							width: 0,
							height: 0,
						}}
					/>
				</Menu.Target>
				<Menu.Dropdown className="fc-context-menu">
					{(hasText || hasImage) && (
						<Menu.Item
							ref={firstShownIndex === 0 ? firstMenuItemRef : undefined}
							leftSection={<Copy size={14} />}
							onClick={onCopy}
						>
							{t("message.copy")}
						</Menu.Item>
					)}
					{canEdit && (
						<Menu.Item
							ref={firstShownIndex === 1 ? firstMenuItemRef : undefined}
							leftSection={<Pencil size={14} />}
							onClick={onEdit}
						>
							{t("message.edit")}
						</Menu.Item>
					)}
					{canCancelSend && (
						<Menu.Item
							ref={firstShownIndex === 2 ? firstMenuItemRef : undefined}
							leftSection={<SquareX size={14} />}
							onClick={onCancelSend}
						>
							{t("message.cancelSend")}
						</Menu.Item>
					)}
					{status === "failed" && (
						<Menu.Item
							ref={firstShownIndex === 3 ? firstMenuItemRef : undefined}
							leftSection={<RotateCcw size={14} />}
							onClick={() => {
								void onRetry();
							}}
						>
							{t("message.retry")}
						</Menu.Item>
					)}
					{canReply && (
						<Menu.Item
							ref={firstShownIndex === 4 ? firstMenuItemRef : undefined}
							leftSection={<CornerUpLeft size={14} />}
							onClick={onReply}
						>
							{t("message.reply")}
						</Menu.Item>
					)}
					{canCreateThread && (
						<Menu.Item
							ref={firstShownIndex === 5 ? firstMenuItemRef : undefined}
							leftSection={<MessageCircle size={14} />}
							onClick={onCreateThread}
						>
							{t("message.createThread")}
						</Menu.Item>
					)}
					{canForward && (
						<Menu.Item
							ref={firstShownIndex === 6 ? firstMenuItemRef : undefined}
							leftSection={<Forward size={14} />}
							onClick={onForward}
						>
							{t("message.forward")}
						</Menu.Item>
					)}
					{canPin && (
						<Menu.Item
							ref={firstShownIndex === 7 ? firstMenuItemRef : undefined}
							leftSection={isPinned ? <PinOff size={14} /> : <Pin size={14} />}
							onClick={onPin}
						>
							{isPinned ? t("message.unpin") : t("message.pin")}
						</Menu.Item>
					)}
					{canSelect && (
						<Menu.Item
							ref={firstShownIndex === 8 ? firstMenuItemRef : undefined}
							leftSection={<SquareDashedMousePointer size={14} />}
							onClick={() => {
								onClose();
								onSelect();
							}}
						>
							{t("message.select")}
						</Menu.Item>
					)}
					{(canBlock || canDelete) && <Menu.Divider />}
					{canBlock && (
						<Menu.Item
							ref={firstShownIndex === 9 ? firstMenuItemRef : undefined}
							color="red"
							leftSection={<Ban size={14} />}
							onClick={onBlock}
						>
							{t("message.block")}
						</Menu.Item>
					)}
					{canDelete && (
						<Menu.Item
							ref={firstShownIndex === 10 ? firstMenuItemRef : undefined}
							color="red"
							leftSection={<Trash2 size={14} />}
							onClick={() => {
								onClose();
								setDeleteError(null);
								setConfirmingDelete(true);
							}}
						>
							{t("message.delete")}
						</Menu.Item>
					)}
				</Menu.Dropdown>
			</Menu>
			<DeleteMessageDialog
				opened={confirmingDelete}
				deleting={deleting}
				error={deleteError}
				onCancel={() => {
					if (!deleting) setConfirmingDelete(false);
				}}
				onDelete={async () => {
					setDeleting(true);
					setDeleteError(null);
					try {
						await Promise.resolve(onDelete());
						setConfirmingDelete(false);
					} catch (err) {
						setDeleteError(err instanceof Error ? err.message : String(err));
					} finally {
						setDeleting(false);
					}
				}}
			/>
		</>
	);
}
