const DEFAULT_MODEL_NAME = 'Модель без названия';

export function createEmptyMetadata(name = DEFAULT_MODEL_NAME) {
    return {
        model: { name, description: '' },
        parts: [],
    };
}

export function normalizeMetadata(input) {
    if (!input || typeof input !== 'object') {
        throw new Error('Файл описаний должен содержать JSON-объект');
    }

    const rawModel = input.model && typeof input.model === 'object' ? input.model : {};
    const rawParts = Array.isArray(input.parts) ? input.parts : [];

    return {
        model: {
            name: String(rawModel.name ?? input.name ?? DEFAULT_MODEL_NAME),
            description: String(rawModel.description ?? input.description ?? ''),
        },
        parts: rawParts
            .filter((part) => part && typeof part === 'object' && part.id != null)
            .map((part) => ({
                id: String(part.id),
                name: String(part.name ?? ''),
                description: String(part.description ?? ''),
            })),
    };
}

export function parseMetadata(text) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        throw new Error('Не удалось разобрать JSON: ' + error.message);
    }
    return normalizeMetadata(parsed);
}

export function applyMetadata(parts, metadata) {
    parts.forEach((part) => {
        const record = metadata.parts.find((item) => item.id === part.id);
        part.name = record?.name || `Часть ${part.index + 1}`;
        part.description = record?.description || '';
    });
}

export function upsertPart(metadata, id, name, description) {
    const index = metadata.parts.findIndex((part) => part.id === id);
    const record = {
        id,
        name: String(name ?? '').trim(),
        description: String(description ?? '').trim(),
    };

    if (index >= 0) {
        metadata.parts[index] = record;
    } else {
        metadata.parts.push(record);
    }

    return record;
}

export function removePart(metadata, id) {
    metadata.parts = metadata.parts.filter((part) => part.id !== id);
}

export function createExportMetadata(metadata, parts) {
    return normalizeMetadata({
        model: metadata.model,
        parts: parts.map((part) => {
            const saved = metadata.parts.find((item) => item.id === part.id);
            return saved ?? {
                id: part.id,
                name: part.name,
                description: part.description,
            };
        }),
    });
}

export function serializeMetadata(metadata, parts = []) {
    const exportData = parts.length ? createExportMetadata(metadata, parts) : normalizeMetadata(metadata);
    return JSON.stringify(exportData, null, 2);
}

export function createMetadataFileName(metadata = {}) {
    let name = String(metadata?.model?.name ?? metadata?.name ?? DEFAULT_MODEL_NAME).trim();

    name = name
        .replace(/[<>:"\/\\|?*\x00-\x1F]/g, '')
        .replace(/\s+/g, '_')
        .replace(/[. ]+$/g, '')
        .slice(0, 80);

    if (!name || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name)) {
        name = DEFAULT_MODEL_NAME.replace(/\s+/g, '_');
    }

    return `3d-visualizer-${name}-metadata.json`;
}
