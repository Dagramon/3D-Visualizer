import demoModelText from '../OBJ/demo-model.obj?raw';
import demoMetadataText from '../OBJ/demo-metadata.json?raw';
import engineMetadataText from '../OBJ/engine-metadata.json?raw';
import { Viewer } from './viewer.js';
import { loadModelFromFile, collectParts } from './modelLoader.js';
import {
    createEmptyMetadata,
    parseMetadata,
    applyMetadata,
    upsertPart,
    removePart,
    serializeMetadata,
    createMetadataFileName,
} from './metadata.js';

const $ = (selector) => document.querySelector(selector);

const BUILTIN_METADATA = {
    'engine.glb': engineMetadataText,
    'engine.gltf': engineMetadataText,
};

const elements = {
    modeButtons: document.querySelectorAll('[data-mode]'),
    modelInput: $('#model-input'),
    jsonInput: $('#json-input'),
    demoButton: $('#demo-button'),
    gridMode: $('#grid-mode'),
    explode: $('#explode'),
    explodeValue: $('#explode-value'),
    viewport: $('#viewport'),
    viewportInfo: $('#viewport-info'),
    viewportName: $('#viewport-name'),
    viewportDescription: $('#viewport-description'),
    resetCamera: $('#reset-camera'),
    status: $('#status'),
    modelInfo: $('#model-info'),
    partList: $('#part-list'),
    partInfo: $('#part-info'),
    editor: $('#editor'),
    partName: $('#part-name'),
    partDescription: $('#part-description'),
    savePart: $('#save-part'),
    deletePart: $('#delete-part'),
    modelName: $('#model-name'),
    modelDescription: $('#model-description'),
    downloadJson: $('#download-json'),
};

let viewer;
let parts = [];
let metadata = createEmptyMetadata();
let pendingMetadata = null;
let selectedPart = null;
let mode = 'user';

viewer = new Viewer(elements.viewport, (part, point) => {
    selectedPart = part;
    renderPartList();
    renderPartInfo();
    renderViewportInfo(part, point);
    fillEditor();
});

bindEvents();
renderAll();

function bindEvents() {
    elements.resetCamera.addEventListener('click', () => {
        viewer.resetCamera();
        setStatus('Камера возвращена в исходное положение');
    });

    elements.modeButtons.forEach((button) => {
        button.addEventListener('click', () => setMode(button.dataset.mode));
    });

    elements.modelInput.addEventListener('change', async (event) => {
        const file = event.target.files?.[0];
        if (file) await safeRun(() => loadModel(file), `Загружена модель: ${file.name}`);
    });

    elements.jsonInput.addEventListener('change', async (event) => {
        const file = event.target.files?.[0];
        if (file) await safeRun(() => loadJson(file), `Загружено описаний: ${file.name}`);
    });

    elements.demoButton.addEventListener('click', () => safeRun(loadDemo, 'Пример загружен'));
    elements.gridMode.addEventListener('change', () => {
        const enabled = elements.gridMode.checked;
        if (enabled && Number(elements.explode.value) < 1) {
            elements.explode.value = '1';
            elements.explodeValue.textContent = '1.00';
        }
        viewer.setExplode(Number(elements.explode.value), enabled);
        viewer.setGridMode(enabled);
        setStatus(enabled ? 'Детали разложены сеткой' : 'Обычная разборка');
    });

    elements.explode.addEventListener('input', () => {
        const value = Number(elements.explode.value);
        elements.explodeValue.textContent = value.toFixed(2);
        viewer.setExplode(value, elements.gridMode.checked);
    });

    elements.savePart.addEventListener('click', () => safeRun(saveSelectedPart, 'Описание части сохранено'));
    elements.deletePart.addEventListener('click', () => safeRun(deleteSelectedPart, 'Описание части удалено'));
    elements.downloadJson.addEventListener('click', () => safeRun(downloadMetadata, 'JSON-файл сформирован'));

    elements.modelName.addEventListener('input', () => {
        metadata.model.name = elements.modelName.value;
        renderModelInfo();
    });
    elements.modelDescription.addEventListener('input', () => {
        metadata.model.description = elements.modelDescription.value;
        renderModelInfo();
    });
}

async function safeRun(action, successMessage) {
    try {
        await action();
        if (successMessage) setStatus(successMessage);
    } catch (error) {
        setStatus(error.message, true);
    }
}

async function loadModel(file, keepMetadata = false) {
    const root = await loadModelFromFile(file);
    parts = collectParts(root);

    if (!pendingMetadata && !keepMetadata) {
        const builtinMetadata = BUILTIN_METADATA[file.name.toLowerCase()];
        metadata = builtinMetadata
            ? parseMetadata(builtinMetadata)
            : createEmptyMetadata(file.name.replace(/\.[^.]+$/, ''));
    }

    const activeMetadata = pendingMetadata ?? metadata;
    applyMetadata(parts, activeMetadata);

    if (pendingMetadata) {
        metadata = pendingMetadata;
        pendingMetadata = null;
    }

    resetExplodeControls();
    viewer.setModel(root, parts);
    selectedPart = null;
    renderAll();
}

async function loadJson(file) {
    const parsed = parseMetadata(await file.text());

    if (parts.length) {
        metadata = parsed;
        applyMetadata(parts, metadata);
    } else {
        pendingMetadata = parsed;
    }

    renderAll();
}

function loadDemo() {
    loadJson(new File([demoMetadataText], 'demo-metadata.json'));
    loadModel(new File([demoModelText], 'demo-model.obj'), true);
}

function saveSelectedPart() {
    if (!selectedPart) {
        throw new Error('Сначала выберите часть модели');
    }

    const record = upsertPart(metadata, selectedPart.id, elements.partName.value, elements.partDescription.value);
    selectedPart.name = record.name || `Часть ${selectedPart.index + 1}`;
    selectedPart.description = record.description;
    renderAll();
}

function deleteSelectedPart() {
    if (!selectedPart) {
        throw new Error('Сначала выберите часть модели');
    }

    removePart(metadata, selectedPart.id);
    selectedPart.name = `Часть ${selectedPart.index + 1}`;
    selectedPart.description = '';
    renderAll();
}

function downloadMetadata() {
    if (!parts.length) {
        throw new Error('Сначала загрузите модель');
    }

    const blob = new Blob([serializeMetadata(metadata, parts)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = createMetadataFileName(metadata);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

function resetExplodeControls() {
    elements.gridMode.checked = false;
    elements.explode.value = '0';
    elements.explodeValue.textContent = '0';
}

function setMode(nextMode) {
    mode = nextMode;
    elements.modeButtons.forEach((button) => {
        button.classList.toggle('active', button.dataset.mode === mode);
    });
    elements.editor.hidden = mode !== 'developer';
    fillEditor();
}

function renderAll() {
    renderModelInfo();
    renderPartList();
    renderPartInfo();
    renderViewportInfo(selectedPart);
    fillEditor();
}

function renderModelInfo() {
    const name = metadata.model.name || 'Модель без названия';
    const description = metadata.model.description || 'Описание не задано.';
    elements.modelInfo.textContent = `${name}\n\n${description}`;
    elements.modelName.value = metadata.model.name;
    elements.modelDescription.value = metadata.model.description;
}

function renderPartList() {
    elements.partList.replaceChildren();

    parts.forEach((part) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = part.name;
        button.classList.toggle('active', selectedPart?.id === part.id);
        button.addEventListener('click', () => viewer.selectById(part.id));
        elements.partList.appendChild(button);
    });
}

function renderPartInfo() {
    if (!selectedPart) {
        elements.partInfo.textContent = 'Выберите часть в сцене или из списка.';
        return;
    }

    const description = selectedPart.description || 'Описание не задано.';
    elements.partInfo.textContent = `${selectedPart.name}\n\n${description}`;
}

function renderViewportInfo(part, point = null) {
    const box = elements.viewportInfo;
    if (!part) {
        box.hidden = true;
        return;
    }

    elements.viewportName.textContent = part.name;
    elements.viewportDescription.textContent = part.description || 'Описание не задано.';
    box.hidden = false;

    const rect = elements.viewport.getBoundingClientRect();
    const left = point ? point.x - rect.left + 14 : 12;
    const top = point ? point.y - rect.top + 14 : 12;
    const maxLeft = Math.max(8, rect.width - box.offsetWidth - 8);
    const maxTop = Math.max(8, rect.height - box.offsetHeight - 8);

    box.style.left = `${Math.min(Math.max(left, 8), maxLeft)}px`;
    box.style.top = `${Math.min(Math.max(top, 8), maxTop)}px`;
}

function fillEditor() {
    const showModel = metadata.model ?? { name: '', description: '' };
    elements.modelName.value = showModel.name;
    elements.modelDescription.value = showModel.description;

    elements.partName.value = selectedPart?.name ?? '';
    elements.partDescription.value = selectedPart?.description ?? '';
}

function setStatus(message, isError = false) {
    elements.status.textContent = message;
    elements.status.classList.toggle('error', isError);
}
