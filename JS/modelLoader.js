import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export async function loadModelFromFile(file) {
    const extension = file.name.split('.').pop()?.toLowerCase();

    if (extension === 'obj') {
        const text = await file.text();
        return new OBJLoader().parse(text);
    }

    if (extension === 'glb' || extension === 'gltf') {
        const data = extension === 'glb' ? await file.arrayBuffer() : await file.text();
        return new Promise((resolve, reject) => {
            new GLTFLoader().parse(data, '', (gltf) => resolve(gltf.scene), reject);
        });
    }

    throw new Error('Поддерживаются файлы .obj, .glb и .gltf');
}

const PART_COLORS = [
    0x9aa5b1,
    0x6c7a89,
    0xd4a373,
];

export function collectParts(root) {
    const parts = [];

    root.traverse((object) => {
        if (!object.isMesh) return;

        const index = parts.length;
        const id = `part-${index + 1}`;
        const name = object.name || `Часть ${index + 1}`;

        object.name = name;
        object.userData.partId = id;

        if (object.material && !object.material.map && !object.material.isMeshStandardMaterial) {
            object.material = object.material.clone();
            object.material.color.setHex(PART_COLORS[index % PART_COLORS.length]);
        }

        parts.push({
            id,
            index,
            name,
            description: '',
            mesh: object,
            basePosition: object.position.clone(),
            baseScale: object.scale.clone(),
            explodePosition: null,
            gridPosition: null,
            gridScale: null,
        });
    });

    return parts;
}
