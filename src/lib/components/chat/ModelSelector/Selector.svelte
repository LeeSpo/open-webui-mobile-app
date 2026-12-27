<script lang="ts">
	import { getAccessToken } from '$lib/stores/session';
	import Comments from '$lib/components/comments/Comments.svelte';
	import type { CommentsRequest } from '$lib/components/comments/CommentsPanel.svelte';
	let comments: CommentsRequest | null = null;
	import { marked } from 'marked';
	import Fuse from 'fuse.js';

	import dayjs from '$lib/dayjs';
	import relativeTime from 'dayjs/plugin/relativeTime';
	dayjs.extend(relativeTime);

	import Spinner from '$lib/components/common/Spinner.svelte';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import { flyAndScale } from '$lib/utils/transitions';
	import { fly } from 'svelte/transition';

	import { onMount, onDestroy, getContext, tick } from 'svelte';

	import { deleteModel, getOllamaVersion, pullModel } from '$lib/apis/ollama';
	import { deleteModelById } from '$lib/apis/models';
	import { unloadModel } from '$lib/apis';
	import {
		downloadProviderModel,
		getErrorMessage,
		getOpenAIConfig,
		getProviderModelDownloadStatus
	} from '$lib/apis/openai';

	import {
		user,
		MODEL_DOWNLOAD_POOL,
		mobile,
		settings,
		config,
		showSettings,
		visibleControls
	} from '$lib/stores';
	import { toast } from 'svelte-sonner';
	import { capitalizeFirstLetter, sanitizeResponseContent, splitStream } from '$lib/utils';
	import {
		resolveLocalizedModelDescription,
		resolveLocalizedModelName
	} from '$lib/utils/localizedContent';
	import { getModels } from '$lib/apis';

	import ChevronDown from '$lib/components/icons/ChevronDown.svelte';
	import Check from '$lib/components/icons/Check.svelte';
	import Download from '$lib/components/icons/Download.svelte';
	import Search from '$lib/components/icons/Search.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';
	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import Switch from '$lib/components/common/Switch.svelte';
	import ChatBubbleOval from '$lib/components/icons/ChatBubbleOval.svelte';
	import Keyframes from '$lib/components/icons/Keyframes.svelte';
	import TagSelector from '$lib/components/workspace/common/TagSelector.svelte';

	import ModelItem from './ModelItem.svelte';
	import { getChatContext } from '$lib/components/chat/context';

	const { models, temporary } = getChatContext();

	const i18n: any = getContext('i18n');

	export let id = '';
	export let value: string | null = '';
	export let values: string[] | null = null;
	export let onModelSelect: (models: string[]) => void = () => {};
	export let compareEnabled = false;
	export let multipleEnabled = false;
	export let disabled = false;
	export let placeholder: string | undefined = undefined;
	export let searchEnabled = true;
	export let searchPlaceholder: string | undefined = undefined;
	export let selectionOnly = false;
	export let includeHidden = false;

	export let items: {
		label: string;
		value: string;
		model: Model;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		[key: string]: any;
	}[] = [];

	export let className = 'w-[20rem]';
	export let triggerClassName = 'text-lg';
	export let placement: 'top' | 'bottom' | 'auto' = 'bottom';
	export let align: 'start' | 'end' = 'start';
	export let showSetDefault = false;
	export let onSetDefault: () => Promise<void> | void = () => {};

	export let pinModelHandler: (modelId: string) => void = () => {};

	let show = false;
	let triggerElement: HTMLElement | null = null;
	let contentElement: HTMLElement | null = null;
	let panelElement: HTMLElement | null = null;
	let dropdownPosition = { top: 0, left: 0, maxHeight: undefined as number | undefined };
	let positionFrame: number | undefined;
	let settleTimers: number[] = [];

	const portal = (node: HTMLElement) => {
		document.body.appendChild(node);
		return {
			destroy() {
				node.remove();
			}
		};
	};

	const measureContent = () => {
		if (!contentElement) return { width: 0, height: 0 };

		const previousMaxHeight = panelElement?.style.maxHeight;
		if (panelElement) panelElement.style.maxHeight = '';
		const rect = contentElement.getBoundingClientRect();
		if (panelElement && previousMaxHeight !== undefined) {
			panelElement.style.maxHeight = previousMaxHeight;
		}

		return { width: rect.width, height: rect.height };
	};

	const visualViewportRect = () => {
		const viewport = window.visualViewport;
		return {
			left: viewport?.offsetLeft ?? 0,
			top: viewport?.offsetTop ?? 0,
			width: viewport?.width ?? window.innerWidth,
			height: viewport?.height ?? window.innerHeight
		};
	};

	const updatePosition = () => {
		if (!show || !triggerElement || $mobile) return;
		const rect = triggerElement.getBoundingClientRect();
		const { width: contentWidth, height: contentHeight } = measureContent();
		const viewport = visualViewportRect();
		const viewportRight = viewport.left + viewport.width;
		const viewportBottom = viewport.top + viewport.height;
		const pad = 8;
		const gap = 2;
		const spaceBelow = viewportBottom - rect.bottom - gap - pad;
		const spaceAbove = rect.top - viewport.top - gap - pad;
		const preferredLeft = align === 'end' && contentWidth ? rect.right - contentWidth : rect.left;
		const maxLeft = contentWidth ? viewportRight - contentWidth - pad : preferredLeft;
		const resolvedPlacement =
			placement === 'auto'
				? contentHeight && spaceBelow < contentHeight && spaceAbove > spaceBelow
					? 'top'
					: 'bottom'
				: placement;
		const availableHeight = resolvedPlacement === 'top' ? spaceAbove : spaceBelow;
		const constrainedHeight =
			contentHeight && availableHeight >= 0
				? Math.min(contentHeight, availableHeight)
				: contentHeight;
		const top =
			resolvedPlacement === 'top' && contentHeight
				? rect.top - constrainedHeight - gap
				: rect.bottom + gap;

		dropdownPosition = {
			top: Math.max(viewport.top + pad, Math.min(top, viewportBottom - pad - constrainedHeight)),
			left: Math.max(viewport.left + pad, Math.min(preferredLeft, maxLeft)),
			maxHeight:
				contentHeight && availableHeight >= 0 && contentHeight > availableHeight
					? Math.max(0, availableHeight)
					: undefined
		};
	};

	const schedulePositionUpdate = () => {
		if (positionFrame != null) cancelAnimationFrame(positionFrame);
		positionFrame = requestAnimationFrame(() => {
			positionFrame = undefined;
			updatePosition();
		});
	};

	const scheduleSettledPositionUpdates = () => {
		for (const timer of settleTimers) window.clearTimeout(timer);
		settleTimers = [];
		schedulePositionUpdate();
		for (const delay of [50, 150, 300]) {
			settleTimers.push(window.setTimeout(schedulePositionUpdate, delay));
		}
	};

	const handleScroll = (event: Event) => {
		if ($mobile) return;
		if (event.target instanceof Node && contentElement?.contains(event.target)) return;
		schedulePositionUpdate();
	};

	const closeSelector = () => {
		show = false;
		sheetDragging = false;
		sheetPointerId = null;
		stopSheetDragListeners();
		document.getElementById(`model-selector-${id}-button`)?.blur();
	};

	const lockBody = () => {
		if (typeof document === 'undefined') return;
		document.body.style.overflow = 'hidden';
	};

	const unlockBody = () => {
		if (typeof document === 'undefined') return;
		document.body.style.overflow = 'unset';
	};

	const SHEET_HALF_RATIO = 0.58;
	const SHEET_FULL_RATIO = 0.92;
	const SHEET_CLOSE_RATIO = 0.28;
	const SHEET_DRAG_THRESHOLD = 8;

	let sheetSnap: 'half' | 'full' = 'half';
	let sheetHeight = 0;
	let sheetDragging = false;
	let sheetDragMoved = false;
	let sheetPointerId: number | null = null;
	let sheetDragStartY = 0;
	let sheetDragStartHeight = 0;

	const viewportHeight = () => window.visualViewport?.height ?? window.innerHeight;

	const sheetSnapHeight = (snap: 'half' | 'full') =>
		Math.round(viewportHeight() * (snap === 'full' ? SHEET_FULL_RATIO : SHEET_HALF_RATIO));

	const resetSheet = () => {
		sheetSnap = 'half';
		sheetDragging = false;
		sheetDragMoved = false;
		sheetPointerId = null;
		sheetHeight = sheetSnapHeight('half');
	};

	const syncSheetToViewport = () => {
		if (!show || !$mobile || sheetDragging) return;
		sheetHeight = sheetSnapHeight(sheetSnap);
	};

	const stopSheetDragListeners = () => {
		window.removeEventListener('pointermove', onSheetPointerMove);
		window.removeEventListener('pointerup', onSheetPointerUp);
		window.removeEventListener('pointercancel', onSheetPointerUp);
	};

	const onSheetPointerDown = (e: PointerEvent) => {
		if (!$mobile || !show || e.button) return;
		e.preventDefault();
		sheetDragging = true;
		sheetDragMoved = false;
		sheetPointerId = e.pointerId;
		sheetDragStartY = e.clientY;
		sheetDragStartHeight = sheetHeight || sheetSnapHeight(sheetSnap);
		window.addEventListener('pointermove', onSheetPointerMove);
		window.addEventListener('pointerup', onSheetPointerUp);
		window.addEventListener('pointercancel', onSheetPointerUp);
	};

	const onSheetPointerMove = (e: PointerEvent) => {
		if (!sheetDragging || e.pointerId !== sheetPointerId) return;
		const delta = sheetDragStartY - e.clientY;
		if (Math.abs(delta) >= SHEET_DRAG_THRESHOLD) {
			sheetDragMoved = true;
		}
		const maxH = sheetSnapHeight('full');
		const minH = Math.round(viewportHeight() * 0.2);
		sheetHeight = Math.min(maxH, Math.max(minH, sheetDragStartHeight + delta));
	};

	const onSheetPointerUp = (e: PointerEvent) => {
		if (!sheetDragging || (sheetPointerId !== null && e.pointerId !== sheetPointerId)) return;
		e.preventDefault();
		sheetDragging = false;
		sheetPointerId = null;
		stopSheetDragListeners();

		if (!sheetDragMoved) {
			sheetSnap = sheetSnap === 'full' ? 'half' : 'full';
			sheetHeight = sheetSnapHeight(sheetSnap);
			return;
		}

		const ratio = sheetHeight / viewportHeight();
		if (ratio < SHEET_CLOSE_RATIO) {
			closeSelector();
			return;
		}

		sheetSnap = ratio >= (SHEET_HALF_RATIO + SHEET_FULL_RATIO) / 2 ? 'full' : 'half';
		sheetHeight = sheetSnapHeight(sheetSnap);
	};

	$: if (show && $mobile) {
		lockBody();
	} else {
		unlockBody();
	}

	const filterChipClass = (active: boolean) =>
		`shrink-0 whitespace-nowrap rounded-full px-3 min-h-9 text-sm font-medium transition-colors ${
			active
				? ($settings?.highContrastMode ?? false)
					? 'bg-base-900 text-base-0 dark:bg-base-100 dark:text-base-900'
					: 'bg-base-800 text-base-0 dark:bg-base-100 dark:text-base-900'
				: ($settings?.highContrastMode ?? false)
					? 'bg-base-200 text-base-900 dark:bg-base-800 dark:text-base-100'
					: 'bg-base-100 text-base-700 dark:bg-base-800 dark:text-base-200'
		}`;

	function handleSearchKeydown(e: KeyboardEvent) {
		if (e.code === 'Enter') {
			if (selectedModelIdx >= filteredItems.length) {
				const target = downloadTargets[selectedModelIdx - filteredItems.length];
				if (target && !target.download) {
					downloadModelHandler(target);
				}
			} else if (filteredItems[selectedModelIdx]) {
				selectItem(filteredItems[selectedModelIdx], selectedModelIdx);
			}
			return;
		} else if (e.code === 'ArrowDown') {
			e.stopPropagation();
			selectedModelIdx = Math.min(
				selectedModelIdx + 1,
				Math.max(filteredItems.length - 1 + downloadTargets.length, 0)
			);
		} else if (e.code === 'ArrowUp') {
			e.stopPropagation();
			selectedModelIdx = Math.max(selectedModelIdx - 1, 0);
		} else {
			selectedModelIdx = 0;
		}

		const item = document.querySelector(`[data-arrow-selected="true"]`);
		item?.scrollIntoView({
			block: 'center',
			inline: 'nearest',
			behavior: 'instant'
		});
	}

	$: downloadRowClass = $mobile
		? 'flex min-h-14 w-full select-none items-center gap-3 rounded-xl px-3 text-left text-sm font-normal text-base-700 outline-hidden transition-colors duration-75 dark:text-base-100'
		: 'flex h-8 w-full select-none items-center gap-2 rounded-xl px-2 text-left text-[0.8125rem] font-normal text-base-700 outline-hidden transition-colors duration-75 dark:text-base-100';

	const focusSearchInput = () => {
		if (!$mobile) {
			document.getElementById('model-search-input')?.focus();
		}
	};
	const focusChatInput = () => {
		if (!$mobile) {
			document
				.getElementById(
					triggerElement?.closest('[data-composer-id]')?.getAttribute('data-composer-id') ??
						'chat-input'
				)
				?.focus();
		}

		if (
			$settings?.highContrastMode &&
			(document.activeElement === document.body || contentElement?.contains(document.activeElement))
		) {
			document.getElementById(`model-selector-${id}-button`)?.focus();
		}
	};

	const toggleOpen = async () => {
		show = !show;
		if (show) {
			searchValue = '';
			listScrollTop = 0;
			if ($mobile) {
				resetSheet();
			}
			if (!selectionOnly) {
				setOllamaVersion();
				setProviderDownloadConnections();
			}
			resetView();
			await tick();
			for (const delay of [0, 50, 150]) {
				window.setTimeout(focusSearchInput, delay);
			}
		} else {
			stopSheetDragListeners();
			document.getElementById(`model-selector-${id}-button`)?.blur();
		}
	};

	export const open = async () => {
		if (!show) {
			await toggleOpen();
		}
	};

	const handleWindowClick = (e: MouseEvent) => {
		if (!show || e.detail === 0) return;
		const target = e.target as Node;
		if (
			(triggerElement && triggerElement.contains(target)) ||
			(contentElement && contentElement.contains(target)) ||
			((target as HTMLElement).closest?.('.model-selector-child-menu') ?? false) ||
			((target as HTMLElement).closest?.('.modal') ?? false)
		) {
			return;
		}
		closeSelector();
	};

	const handleKeydown = (e: KeyboardEvent) => {
		if (show && e.key === 'Escape') {
			if ((e.target as HTMLElement).closest?.('.model-selector-child-menu')) return;
			e.preventDefault();
			e.stopPropagation();
			closeSelector();
		}
	};

	$: tags = Array.from(
		new Set(
			(items ?? [])
				.filter((item) => includeHidden || !(item.model?.info?.meta?.hidden ?? false))
				.flatMap((item) => item.model?.tags ?? [])
				.map((tag) => tag.name.toLowerCase())
		)
	).sort((a, b) => a.localeCompare(b));

	let selectedModel = '';
	$: selectedValues = values ?? (value ? [value] : []);
	$: primaryValue = selectedValues[0] ?? '';
	$: selectedModel = items.find((item) => item.value === primaryValue) ?? '';
	$: selectedCount = selectedValues.filter(Boolean).length;
	$: triggerLabel = selectedModel
		? compareEnabled && selectedCount > 1
			? `${selectedModel.label} +${selectedCount - 1}`
			: selectedModel.label
		: (placeholder ?? $i18n.t('Select a model'));

	let searchValue = '';

	let selectedTag = '';
	let selectedConnectionType = '';
	let selectedFilter = '';
	let modelFilterItems = [];

	let ollamaVersion = null;
	let providerDownloadConnections = [];
	let selectedModelIdx = 0;

	const MANAGEMENT_PROVIDERS = new Set(['llama.cpp', 'lmstudio']);

	const normalizeProvider = (provider = '') => {
		const value = provider.trim().toLowerCase();
		if (value === 'lm studio' || value === 'lm-studio') return 'lmstudio';
		return value;
	};

	const getProviderLabel = (provider = '') => {
		const normalizedProvider = normalizeProvider(provider);
		if (normalizedProvider === 'lmstudio') return $i18n.t('LM Studio');
		if (normalizedProvider === 'llama.cpp') return $i18n.t('llama.cpp');
		return provider;
	};

	const getProviderPoolKey = (connection, model: string) =>
		`${connection.provider}:${connection.idx}:${model}`;

	$: fuse = new Fuse(
		items.map((item) => {
			const _item = {
				...item,
				modelName: resolveLocalizedModelName(item.model, $i18n.language),
				tags: (item.model?.tags ?? []).map((tag) => tag.name).join(' '),
				desc: resolveLocalizedModelDescription(item.model, $i18n.language)
			};
			return _item;
		}),
		{
			keys: ['value', 'tags', 'modelName'],
			threshold: 0.4
		}
	);

	$: filteredItems = (
		searchValue
			? fuse
					.search(searchValue)
					.map((e) => {
						return e.item;
					})
					.filter((item) => {
						if (selectedTag === '') {
							return true;
						}

						return (item.model?.tags ?? [])
							.map((tag) => tag.name.toLowerCase())
							.includes(selectedTag.toLowerCase());
					})
					.filter((item) => {
						if (selectedConnectionType === '') {
							return true;
						} else if (selectedConnectionType === 'local') {
							return item.model?.connection_type === 'local';
						} else if (selectedConnectionType === 'external') {
							return item.model?.connection_type === 'external';
						}
					})
			: items
					.filter((item) => {
						if (selectedTag === '') {
							return true;
						}
						return (item.model?.tags ?? [])
							.map((tag) => tag.name.toLowerCase())
							.includes(selectedTag.toLowerCase());
					})
					.filter((item) => {
						if (selectedConnectionType === '') {
							return true;
						} else if (selectedConnectionType === 'local') {
							return item.model?.connection_type === 'local';
						} else if (selectedConnectionType === 'external') {
							return item.model?.connection_type === 'external';
						}
					})
	).filter((item) => includeHidden || !(item.model?.info?.meta?.hidden ?? false));

	$: sanitizedSearchValue = searchValue.trim();
	$: downloadTargets =
		!selectionOnly && sanitizedSearchValue && $user?.role === 'admin'
			? [
					...(ollamaVersion
						? [
								{
									id: 'ollama',
									label: $i18n.t('Ollama'),
									poolKey: sanitizedSearchValue,
									download: $MODEL_DOWNLOAD_POOL[sanitizedSearchValue],
									actionLabel: $i18n.t(`Pull "{{searchValue}}" from Ollama.com`, {
										searchValue: searchValue
									}),
									type: 'ollama'
								}
							]
						: []),
					...providerDownloadConnections.map((connection) => {
						const poolKey = getProviderPoolKey(connection, sanitizedSearchValue);
						return {
							...connection,
							id: `${connection.provider}:${connection.idx}`,
							label: getProviderLabel(connection.provider),
							poolKey,
							download: $MODEL_DOWNLOAD_POOL[poolKey],
							actionLabel: $i18n.t(`Download "{{searchValue}}" from {{provider}}`, {
								searchValue: searchValue,
								provider: getProviderLabel(connection.provider)
							}),
							type: 'provider'
						};
					})
				]
			: [];
	$: activeDownloadKeys = new Set(
		downloadTargets.filter((target) => target.download).map((target) => target.poolKey)
	);

	$: if (
		selectedTag !== undefined ||
		selectedConnectionType !== undefined ||
		searchValue !== undefined
	) {
		resetView();
	}

	$: modelFilterItems = [
		...(items.find((item) => item.model?.connection_type === 'local')
			? [{ value: 'connection:local', label: $i18n.t('Local') }]
			: []),
		...(items.find((item) => item.model?.connection_type === 'external')
			? [{ value: 'connection:external', label: $i18n.t('External') }]
			: []),
		...tags.map((tag) => ({ value: `tag:${tag}`, label: tag }))
	];

	$: selectedFilter = selectedConnectionType
		? `connection:${selectedConnectionType}`
		: selectedTag
			? `tag:${selectedTag}`
			: '';

	$: if (selectedTag && !modelFilterItems.some((item) => item.value === `tag:${selectedTag}`)) {
		selectedTag = '';
	}

	$: if (
		selectedConnectionType &&
		!modelFilterItems.some((item) => item.value === `connection:${selectedConnectionType}`)
	) {
		selectedConnectionType = '';
	}

	const setModelFilter = (filterValue: string) => {
		if (!filterValue) {
			selectedConnectionType = '';
			selectedTag = '';
		} else if (filterValue.startsWith('connection:')) {
			selectedConnectionType = filterValue.replace('connection:', '');
			selectedTag = '';
		} else if (filterValue.startsWith('tag:')) {
			selectedConnectionType = '';
			selectedTag = filterValue.replace('tag:', '');
		}
	};

	const resetView = async () => {
		await tick();

		const selectedInFiltered = filteredItems.findIndex((item) => item.value === primaryValue);

		if (selectedInFiltered >= 0) {
			// The selected model is visible in the current filter
			selectedModelIdx = selectedInFiltered;
		} else {
			// The selected model is not visible, default to first item in filtered list
			selectedModelIdx = 0;
		}

		// Set the virtual scroll position so the selected item is rendered and centered
		const targetScrollTop = Math.max(0, selectedModelIdx * ITEM_HEIGHT - 128 + ITEM_HEIGHT / 2);
		listScrollTop = targetScrollTop;

		await tick();

		if (listContainer) {
			listContainer.scrollTop = targetScrollTop;
		}

		await tick();
		const item = document.querySelector(`[data-arrow-selected="true"]`);
		item?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
	};

	const setCompareEnabled = (enabled: boolean) => {
		compareEnabled = enabled;

		if (!enabled && values) {
			values = [primaryValue || selectedValues[0] || ''];
			value = values[0];
			onModelSelect(values);
		}
	};

	const selectItem = (item, index: number) => {
		selectedModelIdx = index;

		if (values) {
			if (compareEnabled) {
				const nextValues = selectedValues.includes(item.value)
					? selectedValues.length > 1
						? selectedValues.filter((selectedValue) => selectedValue !== item.value)
						: selectedValues
					: [...selectedValues.filter(Boolean), item.value];

				values = nextValues.length ? nextValues : [item.value];
				value = values[0];
				onModelSelect(values);
				return;
			}

			values = [item.value];
			value = item.value;
			onModelSelect(values);
			show = false;
			window.setTimeout(focusChatInput, 0);
			return;
		}

		value = item.value;
		show = false;
		window.setTimeout(focusChatInput, 0);
	};

	const setDefaultHandler = async () => {
		await onSetDefault();
	};

	const pullModelHandler = async () => {
		const sanitizedModelTag = searchValue.trim().replace(/^ollama\s+(run|pull)\s+/, '');

		console.log($MODEL_DOWNLOAD_POOL);
		if ($MODEL_DOWNLOAD_POOL[sanitizedModelTag]) {
			toast.error(
				$i18n.t(`Model '{{modelTag}}' is already in queue for downloading.`, {
					modelTag: sanitizedModelTag
				})
			);
			return;
		}
		if (Object.keys($MODEL_DOWNLOAD_POOL).length === 3) {
			toast.error(
				$i18n.t('Maximum of 3 models can be downloaded simultaneously. Please try again later.')
			);
			return;
		}

		const [res, controller] = await pullModel(getAccessToken(), sanitizedModelTag, '0').catch(
			(error) => {
				toast.error(`${error}`);
				return null;
			}
		);

		if (res) {
			const reader = res.body
				.pipeThrough(new TextDecoderStream())
				.pipeThrough(splitStream('\n'))
				.getReader();

			MODEL_DOWNLOAD_POOL.set({
				...$MODEL_DOWNLOAD_POOL,
				[sanitizedModelTag]: {
					...$MODEL_DOWNLOAD_POOL[sanitizedModelTag],
					abortController: controller,
					reader,
					model: sanitizedModelTag,
					done: false
				}
			});

			while (true) {
				try {
					const { value, done } = await reader.read();
					if (done) break;

					let lines = value.split('\n');

					for (const line of lines) {
						if (line !== '') {
							let data = JSON.parse(line);
							console.log(data);
							if (data.error) {
								throw data.error;
							}
							if (data.detail) {
								throw data.detail;
							}

							if (data.status) {
								if (data.digest) {
									let downloadProgress = 0;
									if (data.completed) {
										downloadProgress = Math.round((data.completed / data.total) * 1000) / 10;
									} else {
										downloadProgress = 100;
									}

									MODEL_DOWNLOAD_POOL.set({
										...$MODEL_DOWNLOAD_POOL,
										[sanitizedModelTag]: {
											...$MODEL_DOWNLOAD_POOL[sanitizedModelTag],
											pullProgress: downloadProgress,
											digest: data.digest
										}
									});
								} else {
									toast.success(data.status);

									MODEL_DOWNLOAD_POOL.set({
										...$MODEL_DOWNLOAD_POOL,
										[sanitizedModelTag]: {
											...$MODEL_DOWNLOAD_POOL[sanitizedModelTag],
											done: data.status === 'success'
										}
									});
								}
							}
						}
					}
				} catch (error) {
					console.log(error);
					if (typeof error !== 'string') {
						error = error.message;
					}

					toast.error(getErrorMessage(error));
					// opts.callback({ success: false, error, modelName: opts.modelName });
					break;
				}
			}

			if ($MODEL_DOWNLOAD_POOL[sanitizedModelTag].done) {
				toast.success(
					$i18n.t(`Model '{{modelName}}' has been successfully downloaded.`, {
						modelName: sanitizedModelTag
					})
				);

				models.set(await getModels(getAccessToken()));
			} else {
				toast.error($i18n.t('Download canceled'));
			}

			delete $MODEL_DOWNLOAD_POOL[sanitizedModelTag];

			MODEL_DOWNLOAD_POOL.set({
				...$MODEL_DOWNLOAD_POOL
			});
		}
	};

	const setOllamaVersion = async () => {
		ollamaVersion = await getOllamaVersion(getAccessToken()).catch((error) => false);
	};

	const downloadProviderModelHandler = async (connection) => {
		const model = sanitizedSearchValue;
		const poolKey = getProviderPoolKey(connection, model);

		if ($MODEL_DOWNLOAD_POOL[poolKey]) {
			toast.error(
				$i18n.t(`Model '{{modelTag}}' is already in queue for downloading.`, {
					modelTag: model
				})
			);
			return;
		}
		if (Object.keys($MODEL_DOWNLOAD_POOL).length === 3) {
			toast.error(
				$i18n.t('Maximum of 3 models can be downloaded simultaneously. Please try again later.')
			);
			return;
		}

		const controller = new AbortController();
		MODEL_DOWNLOAD_POOL.set({
			...$MODEL_DOWNLOAD_POOL,
			[poolKey]: {
				abortController: controller,
				model,
				providerLabel: getProviderLabel(connection.provider),
				done: false
			}
		});

		try {
			const res = await downloadProviderModel(
				getAccessToken(),
				connection.idx,
				model,
				controller.signal
			);
			const jobId = res?.job_id;

			if (res?.status) {
				MODEL_DOWNLOAD_POOL.set({
					...$MODEL_DOWNLOAD_POOL,
					[poolKey]: {
						...$MODEL_DOWNLOAD_POOL[poolKey],
						digest: res.status,
						done: ['completed', 'already_downloaded'].includes(res.status)
					}
				});
			}

			if (jobId) {
				while (!controller.signal.aborted) {
					await new Promise((resolve) => setTimeout(resolve, 1500));
					if (controller.signal.aborted) break;

					const status = await getProviderModelDownloadStatus(
						getAccessToken(),
						connection.idx,
						jobId,
						controller.signal
					);
					const total = status?.total_size_bytes ?? 0;
					const downloaded = status?.downloaded_bytes ?? 0;
					const pullProgress = total ? Math.round((downloaded / total) * 1000) / 10 : undefined;

					MODEL_DOWNLOAD_POOL.set({
						...$MODEL_DOWNLOAD_POOL,
						[poolKey]: {
							...$MODEL_DOWNLOAD_POOL[poolKey],
							...(pullProgress !== undefined ? { pullProgress } : {}),
							digest: status?.status ?? ''
						}
					});

					if (status?.status === 'completed') {
						MODEL_DOWNLOAD_POOL.set({
							...$MODEL_DOWNLOAD_POOL,
							[poolKey]: {
								...$MODEL_DOWNLOAD_POOL[poolKey],
								pullProgress: 100,
								done: true
							}
						});
						break;
					}
					if (status?.status === 'failed') {
						throw status?.error ?? 'Download failed';
					}
				}
			} else if (!$MODEL_DOWNLOAD_POOL[poolKey]?.done) {
				MODEL_DOWNLOAD_POOL.set({
					...$MODEL_DOWNLOAD_POOL,
					[poolKey]: {
						...$MODEL_DOWNLOAD_POOL[poolKey],
						pullProgress: 100,
						done: true
					}
				});
			}

			if ($MODEL_DOWNLOAD_POOL[poolKey]?.done) {
				toast.success(
					$i18n.t(`Model '{{modelName}}' has been successfully downloaded.`, {
						modelName: model
					})
				);
				models.set(await getModels(getAccessToken()));
			}
		} catch (error) {
			if (!controller.signal.aborted) {
				toast.error(getErrorMessage(error));
			}
		}

		delete $MODEL_DOWNLOAD_POOL[poolKey];
		MODEL_DOWNLOAD_POOL.set({
			...$MODEL_DOWNLOAD_POOL
		});
	};

	const downloadModelHandler = (target) => {
		if (target.type === 'ollama') {
			pullModelHandler();
			return;
		}

		downloadProviderModelHandler(target);
	};

	const setProviderDownloadConnections = async () => {
		if ($user?.role !== 'admin') {
			providerDownloadConnections = [];
			return;
		}

		const openaiConfig = await getOpenAIConfig(getAccessToken()).catch(() => null);
		providerDownloadConnections = openaiConfig?.ENABLE_OPENAI_API
			? (openaiConfig.OPENAI_API_BASE_URLS ?? [])
					.map((url: string, idx: number) => {
						const config =
							openaiConfig.OPENAI_API_CONFIGS?.[idx] ??
							openaiConfig.OPENAI_API_CONFIGS?.[String(idx)] ??
							openaiConfig.OPENAI_API_CONFIGS?.[url] ??
							{};

						return {
							idx,
							url,
							provider: normalizeProvider(config?.provider ?? '')
						};
					})
					.filter((connection) => MANAGEMENT_PROVIDERS.has(connection.provider))
			: [];
	};

	onMount(() => {
		window.addEventListener('scroll', handleScroll, true);
		window.visualViewport?.addEventListener('resize', scheduleSettledPositionUpdates);
		window.visualViewport?.addEventListener('scroll', schedulePositionUpdate);
		window.visualViewport?.addEventListener('resize', syncSheetToViewport);

		return () => {
			if (positionFrame != null) cancelAnimationFrame(positionFrame);
			for (const timer of settleTimers) window.clearTimeout(timer);
			stopSheetDragListeners();
			window.removeEventListener('scroll', handleScroll, true);
			window.visualViewport?.removeEventListener('resize', scheduleSettledPositionUpdates);
			window.visualViewport?.removeEventListener('scroll', schedulePositionUpdate);
			window.visualViewport?.removeEventListener('resize', syncSheetToViewport);
		};
	});

	onDestroy(() => {
		stopSheetDragListeners();
		unlockBody();
	});

	const cancelModelPullHandler = async (model: string) => {
		const { reader, abortController, providerLabel } = $MODEL_DOWNLOAD_POOL[model];
		if (abortController) {
			abortController.abort();
		}
		if (reader) {
			await reader.cancel();
			delete $MODEL_DOWNLOAD_POOL[model];
			MODEL_DOWNLOAD_POOL.set({
				...$MODEL_DOWNLOAD_POOL
			});
			toast.success($i18n.t('{{model}} download has been canceled', { model: model }));
		} else {
			const displayModel = $MODEL_DOWNLOAD_POOL[model]?.model ?? model;
			delete $MODEL_DOWNLOAD_POOL[model];
			MODEL_DOWNLOAD_POOL.set({
				...$MODEL_DOWNLOAD_POOL
			});
			toast.success(
				$i18n.t('{{model}} download has been canceled', {
					model: providerLabel ? `${displayModel} (${providerLabel})` : displayModel
				})
			);
		}
	};

	const unloadModelHandler = async (model: string) => {
		const res = await unloadModel(getAccessToken(), model).catch((error) => {
			toast.error($i18n.t('Error unloading model: {{error}}', { error }));
		});

		if (res) {
			toast.success($i18n.t('Model unloaded successfully'));
			models.set(await getModels(getAccessToken()));
		}
	};

	let showDeleteConfirm = false;
	let deleteModelTarget: any = null;

	const deleteModelHandler = async (model: any) => {
		show = false;
		deleteModelTarget = model;
		showDeleteConfirm = true;
	};

	const confirmDeleteModel = async () => {
		const model = deleteModelTarget;
		if (!model) return;

		let success = false;

		if (model?.info?.base_model_id) {
			// Workspace model: only delete the workspace model record, not the underlying base model
			const res = await deleteModelById(getAccessToken(), model.id).catch((error) => {
				toast.error($i18n.t('Error deleting model: {{error}}', { error }));
				return null;
			});
			success = !!res;
		} else {
			// Base Ollama model: delete from Ollama directly
			const res = await deleteModel(getAccessToken(), model.id).catch((error) => {
				toast.error($i18n.t('Error deleting model: {{error}}', { error }));
				return null;
			});
			success = !!res;
		}

		if (success) {
			toast.success(
				$i18n.t('Model {{modelName}} deleted successfully', { modelName: model.name ?? model.id })
			);

			// If the deleted model was selected, clear the selection
			if (value === model.id) {
				value = '';
			}

			models.set(await getModels(getAccessToken()));
		}

		deleteModelTarget = null;
	};

	const DESKTOP_ITEM_HEIGHT = 32;
	const MOBILE_ITEM_HEIGHT = 56;
	$: ITEM_HEIGHT = $mobile ? MOBILE_ITEM_HEIGHT : DESKTOP_ITEM_HEIGHT;
	const OVERSCAN = 10;

	let listScrollTop = 0;
	let listContainer;
	let listViewportHeight = 288;

	const trackListViewport = (node: HTMLElement) => {
		const updateHeight = () => {
			listViewportHeight = node.clientHeight || 288;
		};

		updateHeight();

		if (!('ResizeObserver' in window)) {
			return { destroy() {} };
		}

		const observer = new ResizeObserver(updateHeight);
		observer.observe(node);

		return {
			destroy() {
				observer.disconnect();
			}
		};
	};

	$: visibleStart = Math.max(0, Math.floor(listScrollTop / ITEM_HEIGHT) - OVERSCAN);
	$: visibleEnd = Math.min(
		filteredItems.length,
		Math.ceil((listScrollTop + listViewportHeight) / ITEM_HEIGHT) + OVERSCAN
	);
</script>

<ConfirmDialog
	bind:show={showDeleteConfirm}
	title={$i18n.t('Delete Model')}
	message={$i18n.t('Are you sure you want to delete **{{modelName}}**?', {
		modelName: deleteModelTarget?.name ?? deleteModelTarget?.id ?? ''
	})}
	on:confirm={() => {
		confirmDeleteModel();
	}}
/>

<svelte:window on:click|capture={handleWindowClick} on:keydown|capture={handleKeydown} />

<div class="relative flex w-full">
	<button
		bind:this={triggerElement}
		class="focus-ring relative w-full {($settings?.highContrastMode ?? false)
			? ''
			: 'outline-hidden focus:outline-hidden'}"
		aria-label={selectedModel
			? $i18n.t('Selected model: {{modelName}}', { modelName: triggerLabel })
			: (placeholder ?? $i18n.t('Select a model'))}
		aria-haspopup="listbox"
		aria-expanded={show}
		id="model-selector-{id}-button"
		type="button"
		{disabled}
		on:click={toggleOpen}
	>
		<div
			class="flex w-full min-w-0 text-left px-0.5 bg-transparent {triggerClassName} justify-between {($settings?.highContrastMode ??
			false)
				? 'dark:placeholder-base-100 placeholder-base-800'
				: 'placeholder-base-400'}"
			on:mouseenter={async () => {
				models.set(await getModels(getAccessToken()));
			}}
		>
			<span class="min-w-0 flex-1 truncate">{triggerLabel}</span>
			<ChevronDown
				className="ml-1 {$mobile ? 'size-3.5' : 'size-2.5'} shrink-0 self-center"
				strokeWidth="2.5"
			/>
		</div>
	</button>

	{#snippet selectorBody()}
		{#if searchEnabled}
			{#if $mobile}
				<div class="flex shrink-0 items-center gap-1 px-3 pb-2">
					<div
						class="flex min-h-10 flex-1 items-center gap-2 rounded-xl bg-base-100 px-3 dark:bg-base-800"
					>
						<Search className="size-4 shrink-0" strokeWidth="2" />
						<input
							id="model-search-input"
							bind:value={searchValue}
							class="h-10 w-full bg-transparent text-sm font-normal outline-hidden placeholder:text-base-400 dark:placeholder:text-base-500"
							placeholder={searchPlaceholder ?? $i18n.t('Search a model')}
							autocomplete="off"
							aria-label={$i18n.t('Search In Models')}
							on:keydown={handleSearchKeydown}
						/>
					</div>
					<button
						type="button"
						class="flex size-10 shrink-0 items-center justify-center rounded-full text-base-500 hover:bg-base-100 dark:text-base-400 dark:hover:bg-base-800"
						aria-label={$i18n.t('Close')}
						on:click={closeSelector}
					>
						<XMark className="size-5" />
					</button>
				</div>

				{#if modelFilterItems.length > 0 || (multipleEnabled && items.length > 0)}
					<div class="flex shrink-0 gap-2 overflow-x-auto px-4 pb-2 scrollbar-none">
						{#if multipleEnabled && items.length > 0}
							<button
								type="button"
								class={filterChipClass(compareEnabled)}
								aria-pressed={compareEnabled}
								on:click={() => {
									setCompareEnabled(!compareEnabled);
								}}
							>
								{$i18n.t('Compare')}
							</button>
						{/if}

						<button
							type="button"
							class={filterChipClass(!selectedFilter)}
							on:click={() => setModelFilter('')}
						>
							{$i18n.t('All')}
						</button>

						{#each modelFilterItems as filter (filter.value)}
							<button
								type="button"
								class="{filterChipClass(selectedFilter === filter.value)} capitalize"
								on:click={() => setModelFilter(selectedFilter === filter.value ? '' : filter.value)}
							>
								{filter.label}
							</button>
						{/each}
					</div>
				{/if}
			{:else}
				<div class="my-0.5 flex ml-2 mr-0.5 h-[1.6875rem] shrink-0 items-center gap-2">
					<Search className=" size-3.5 shrink-0" strokeWidth="2" />

					<input
						id="model-search-input"
						bind:value={searchValue}
						class="w-full bg-transparent text-[0.8125rem] font-normal outline-hidden placeholder:text-base-400 dark:placeholder:text-base-500"
						placeholder={searchPlaceholder ?? $i18n.t('Search a model')}
						autocomplete="off"
						aria-label={$i18n.t('Search In Models')}
						on:keydown={handleSearchKeydown}
					/>

					{#if modelFilterItems.length > 0 || (multipleEnabled && items.length > 0)}
						<div class="flex min-w-0 shrink-0 items-center gap-0.5">
							{#if multipleEnabled && items.length > 0}
								<Tooltip content={$i18n.t('Compare')}>
									<button
										type="button"
										class="focus-ring flex size-[1.375rem] shrink-0 items-center justify-center rounded-lg transition-colors duration-100 {compareEnabled
											? ($settings?.highContrastMode ?? false)
												? 'bg-base-200 text-base-900 hover:bg-base-200 dark:bg-base-800 dark:text-base-100 dark:hover:bg-base-800'
												: 'bg-base-50 text-base-700 hover:bg-base-50 dark:bg-base-800/60 dark:text-base-200 dark:hover:bg-base-800/60'
											: ($settings?.highContrastMode ?? false)
												? 'text-base-700 hover:bg-base-200 hover:text-base-900 dark:text-base-300 dark:hover:bg-base-800 dark:hover:text-base-100'
												: 'text-base-500 hover:bg-base-50/40 hover:text-base-900 dark:text-base-400 dark:hover:bg-base-800/40 dark:hover:text-base-100'}"
										aria-label={$i18n.t('Compare')}
										aria-pressed={compareEnabled}
										on:click={() => {
											setCompareEnabled(!compareEnabled);
										}}
									>
										<Keyframes className="size-3" strokeWidth="2" />
									</button>
								</Tooltip>
							{/if}

							{#if modelFilterItems.length > 0}
								<TagSelector
									bind:value={selectedFilter}
									placeholder={$i18n.t('All')}
									align="end"
									items={modelFilterItems}
									triggerClass="relative flex h-[1.375rem] max-w-32 items-center gap-0.5 rounded-xl bg-transparent px-1.5 text-[0.6875rem] font-normal transition-colors duration-100 {($settings?.highContrastMode ??
									false)
										? 'text-base-700 hover:bg-base-200 hover:text-base-900 dark:text-base-300 dark:hover:bg-base-800 dark:hover:text-base-100'
										: 'text-base-500 hover:bg-base-50/40 hover:text-base-900 dark:text-base-400 dark:hover:bg-base-800/40 dark:hover:text-base-100'}"
									itemClass="flex h-[1.6875rem] w-full cursor-pointer items-center gap-2 rounded-xl bg-transparent px-2 text-[0.8125rem] capitalize {($settings?.highContrastMode ??
									false)
										? 'hover:bg-base-200 hover:text-base-900 dark:hover:bg-base-800 dark:hover:text-base-100'
										: 'hover:bg-base-50/40 hover:text-base-900 dark:hover:bg-base-800/40 dark:hover:text-base-100'}"
									contentClass="min-w-36 model-selector-child-menu"
									onChange={setModelFilter}
								/>
							{/if}
						</div>
					{/if}
				</div>
			{/if}
		{/if}

		<div class="group relative flex min-h-0 flex-1 flex-col">
			{#if filteredItems.length === 0}
				{#if items.length === 0 && $user?.role === 'admin'}
					<div class="my-2 flex w-full flex-col items-start justify-center px-4 py-3 text-start">
						<div class="mb-0.5 text-xs font-normal leading-4 text-base-800 dark:text-base-100">
							{$i18n.t('No models available')}
						</div>
						<div class="w-full text-[0.6875rem] leading-3.5 text-base-500 dark:text-base-400">
							{$i18n.t('Connect to an AI provider to start chatting')}
						</div>
						<button
							type="button"
							class="focus-ring mt-3 rounded-lg px-0 py-1 text-[0.6875rem] font-normal leading-none text-base-600 underline-offset-2 transition-colors duration-100 hover:text-base-800 hover:underline focus:outline-hidden focus:underline dark:text-base-300 dark:hover:text-base-100"
							on:click={() => {
								show = false;
								showSettings.set('admin:connections');
							}}
						>
							{$i18n.t('Manage Connections')}
						</button>
					</div>
				{:else}
					<div class="">
						<div
							class="flex min-h-8 items-center rounded-xl px-2 text-[0.8125rem] text-base-700 dark:text-base-100"
						>
							{$i18n.t('No results found')}
						</div>
					</div>
				{/if}
			{:else}
				<!-- svelte-ignore a11y-no-static-element-interactions -->
				<div
					class="min-h-0 overflow-y-auto overscroll-contain {$mobile ? 'flex-1 px-1' : 'flex-1'}"
					style={$mobile ? '' : 'max-height: 18rem;'}
					role="listbox"
					aria-label={$i18n.t('Available models')}
					bind:this={listContainer}
					use:trackListViewport
					on:scroll={() => {
						listScrollTop = listContainer.scrollTop;
					}}
				>
					<div style="height: {visibleStart * ITEM_HEIGHT}px;" />
					{#each filteredItems.slice(visibleStart, visibleEnd) as item, i (item.value)}
						{@const index = visibleStart + i}
						<ModelItem
							{selectedModelIdx}
							{item}
							{index}
							value={primaryValue}
							onComment={(request) => (comments = request)}
							{pinModelHandler}
							{unloadModelHandler}
							{deleteModelHandler}
							{selectionOnly}
							{compareEnabled}
							{selectedValues}
							onClick={() => {
								selectItem(item, index);
							}}
						/>
					{/each}
					<div style="height: {(filteredItems.length - visibleEnd) * ITEM_HEIGHT}px;" />
				</div>
			{/if}

			{#each downloadTargets as target, targetIndex (target.id)}
				{#if target.download}
					<Tooltip
						content={target.download?.digest && target.download.digest !== 'downloading'
							? target.download.digest
							: searchValue}
						placement="top-start"
					>
						<div
							role="option"
							aria-selected={selectedModelIdx === filteredItems.length + targetIndex}
							data-arrow-selected={selectedModelIdx === filteredItems.length + targetIndex}
							class="{downloadRowClass} {selectedModelIdx === filteredItems.length + targetIndex
								? ($settings?.highContrastMode ?? false)
									? 'bg-base-200 dark:bg-base-800'
									: 'bg-base-50/70 dark:bg-base-800/60'
								: ''}"
						>
							<Spinner className="size-3 shrink-0 text-base-400 dark:text-base-500" />
							<div class="min-w-0 flex-1 truncate">
								{$i18n.t('Downloading "{{searchValue}}"', { searchValue: searchValue })}
							</div>
							{#if 'pullProgress' in target.download}
								<div
									class="shrink-0 text-[0.6875rem] tabular-nums text-base-500 dark:text-base-400"
								>
									{target.download.pullProgress}%
								</div>
							{/if}
							<button
								class="focus-ring flex size-4 shrink-0 items-center justify-center rounded text-base-400 hover:text-base-600 dark:text-base-500 dark:hover:text-base-300"
								aria-label={$i18n.t('Cancel download of {{model}}', { model: searchValue })}
								on:click|stopPropagation={() => {
									cancelModelPullHandler(target.poolKey);
								}}
							>
								<svg
									class="size-2.5"
									aria-hidden="true"
									xmlns="http://www.w3.org/2000/svg"
									width="24"
									height="24"
									fill="currentColor"
									viewBox="0 0 24 24"
								>
									<path
										stroke="currentColor"
										stroke-linecap="round"
										stroke-linejoin="round"
										stroke-width="2.5"
										d="M6 18 17.94 6M18 18 6.06 6"
									/>
								</svg>
							</button>
						</div>
					</Tooltip>
				{:else}
					<Tooltip content={target.actionLabel} placement="top-start">
						<button
							type="button"
							role="option"
							aria-selected={selectedModelIdx === filteredItems.length + targetIndex}
							data-arrow-selected={selectedModelIdx === filteredItems.length + targetIndex}
							class="focus-ring cursor-pointer {downloadRowClass} {($settings?.highContrastMode ??
							false)
								? 'hover:bg-base-200 dark:hover:bg-base-800'
								: 'hover:bg-base-50/40 dark:hover:bg-base-800/40'} {selectedModelIdx ===
							filteredItems.length + targetIndex
								? ($settings?.highContrastMode ?? false)
									? 'bg-base-200 dark:bg-base-800'
									: 'bg-base-50/70 dark:bg-base-800/60'
								: ''}"
							on:click={() => {
								downloadModelHandler(target);
							}}
						>
							<Download className="size-3.5 shrink-0 text-base-400 dark:text-base-500" />
							<div class="min-w-0 flex-1 truncate">
								{$i18n.t('Download "{{searchValue}}"', { searchValue: searchValue })}
							</div>
							<div class="shrink-0 truncate text-[0.6875rem] text-base-500 dark:text-base-400">
								{target.label}
							</div>
						</button>
					</Tooltip>
				{/if}
			{/each}

			{#each selectionOnly ? [] : Object.keys($MODEL_DOWNLOAD_POOL).filter((model) => !activeDownloadKeys.has(model)) as model}
				{@const download = $MODEL_DOWNLOAD_POOL[model]}
				{@const downloadName = download?.model ?? model}
				<Tooltip
					content={download?.digest && download.digest !== 'downloading'
						? download.digest
						: downloadName}
					placement="top-start"
				>
					<div class={downloadRowClass}>
						<Spinner className="size-3 shrink-0 text-base-400 dark:text-base-500" />
						<div class="min-w-0 flex-1 truncate">
							Downloading "{downloadName}"{download?.providerLabel
								? ` from ${download.providerLabel}`
								: ''}
						</div>
						{#if 'pullProgress' in download}
							<div class="shrink-0 text-[0.6875rem] tabular-nums text-base-500 dark:text-base-400">
								{download.pullProgress}%
							</div>
						{/if}
						<button
							class="focus-ring flex size-4 shrink-0 items-center justify-center rounded text-base-400 hover:text-base-600 dark:text-base-500 dark:hover:text-base-300"
							aria-label={$i18n.t('Cancel download of {{model}}', { model: downloadName })}
							on:click|stopPropagation={() => {
								cancelModelPullHandler(model);
							}}
						>
							<svg
								class="size-2.5"
								aria-hidden="true"
								xmlns="http://www.w3.org/2000/svg"
								width="24"
								height="24"
								fill="currentColor"
								viewBox="0 0 24 24"
							>
								<path
									stroke="currentColor"
									stroke-linecap="round"
									stroke-linejoin="round"
									stroke-width="2.5"
									d="M6 18 17.94 6M18 18 6.06 6"
								/>
							</svg>
						</button>
					</div>
				</Tooltip>
			{/each}
		</div>

		{#if showSetDefault && $visibleControls['models.set_default']}
			<div
				class="flex shrink-0 items-center {$mobile
					? 'border-t border-base-100 px-4 py-2 dark:border-base-800'
					: 'justify-end px-2 py-1 leading-none'}"
			>
				<button
					type="button"
					class="focus-ring {$mobile
						? 'min-h-11 w-full rounded-xl text-sm font-medium text-base-700 hover:bg-base-100 dark:text-base-200 dark:hover:bg-base-800'
						: 'text-[0.65rem] font-normal leading-none text-base-500 underline-offset-2 transition-colors duration-100 hover:text-base-700 hover:underline dark:text-base-500 dark:hover:text-base-300'}"
					on:click|stopPropagation={setDefaultHandler}
				>
					{$i18n.t('Set as default')}
				</button>
			</div>
		{:else}
			<div class="shrink-0 {$mobile ? 'pb-3' : 'pb-1'}"></div>
		{/if}

		<div class="hidden w-[42rem]" />
		<div class="hidden w-[28rem]" />
		<div class="hidden w-[24rem]" />
		<div class="hidden w-[22rem]" />
		<div class="hidden w-[20rem]" />
	{/snippet}

	{#if show}
		{#if $mobile}
			<div
				use:portal
				class="fixed inset-0 z-[9999] flex h-full max-h-[100dvh] flex-col justify-end"
			>
				<button
					type="button"
					class="absolute inset-0 bg-black/40"
					aria-label={$i18n.t('Close')}
					on:click={closeSelector}
				></button>
				<div
					bind:this={contentElement}
					class="relative z-10 flex min-h-0 w-full flex-col overflow-hidden rounded-t-2xl border-t border-base-100 bg-base-0 pb-[env(safe-area-inset-bottom,0px)] shadow-lg outline-hidden dark:border-base-800 dark:bg-base-850 dark:text-base-0"
					style="height: {sheetHeight ? `${sheetHeight}px` : '58dvh'}; transition: {sheetDragging
						? 'none'
						: 'height 200ms ease'};"
					role="dialog"
					aria-modal="true"
					aria-label={placeholder ?? $i18n.t('Select a model')}
					in:fly={{ y: 80, duration: 180 }}
				>
					<button
						type="button"
						class="flex w-full shrink-0 touch-none flex-col items-center pt-2 pb-2"
						aria-label={$i18n.t('Resize')}
						on:pointerdown={onSheetPointerDown}
					>
						<div class="h-1 w-10 rounded-full bg-base-300 dark:bg-base-600"></div>
					</button>
					{@render selectorBody()}
				</div>
			</div>
		{:else}
			<div
				use:portal
				bind:this={contentElement}
				style="position: fixed; z-index: 9999; top: {dropdownPosition.top}px; left: {dropdownPosition.left}px;"
			>
				<div
					bind:this={panelElement}
					class="z-40 {className ??
						'w-[20rem]'} max-w-[calc(100vw-1rem)] justify-start rounded-xl border border-base-100 bg-base-0 p-0.5 shadow-lg outline-hidden dark:border-base-800 dark:bg-base-850 dark:text-base-0 flex flex-col overflow-hidden"
					style={dropdownPosition.maxHeight ? `max-height: ${dropdownPosition.maxHeight}px;` : ''}
					transition:flyAndScale
				>
					{@render selectorBody()}
				</div>
			</div>
		{/if}
	{/if}
</div>

<Comments modal bind:view={comments} />
