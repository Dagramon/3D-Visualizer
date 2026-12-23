import * as THREE from 'three';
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
            new GLTFLoader().parse(data, '', (gltf) => {
                prepareGltfMaterials(gltf.scene);
                resolve(gltf.scene);
            }, reject);
        });
    }

    throw new Error('Поддерживаются файлы .obj, .glb и .gltf');
}

function prepareGltfMaterials(root) {
    const processed = new Set();

    root.traverse((object) => {
        if (!object.isMesh) return;

        object.castShadow = false;
        object.receiveShadow = false;

        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.filter(Boolean).forEach((material) => {
            if (processed.has(material)) return;
            processed.add(material);

            // В glTF часть материалов может быть помечена как полупрозрачная (alphaMode BLEND).
            // Делаем все поверхности полностью непрозрачными, чтобы сквозь детали не было видно.
            material.transparent = false;
            material.opacity = 1;
            material.depthWrite = true;
            material.depthTest = true;
            material.alphaTest = 0;
            material.blending = THREE.NormalBlending;
            material.side = THREE.DoubleSide;

            if (material.isMeshStandardMaterial) {
                // Без окружения металлические материалы выглядят тёмными, как в тени.
                // Делаем их матовыми и убираем карты затенения.
                material.metalness = 0;
                material.roughness = 0.9;
                material.aoMap = null;
                material.lightMap = null;
                material.emissiveMap = null;
                material.envMapIntensity = 0;
            }

            material.needsUpdate = true;
        });
    });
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

        const colorizeMaterial = (material, materialIndex) => {
            if (!material || material.map) return material;

            const coloredMaterial = material.clone();
            coloredMaterial.color.setHex(PART_COLORS[(index + materialIndex) % PART_COLORS.length]);
            return coloredMaterial;
        };

        if (Array.isArray(object.material)) {
            object.material = object.material.map(colorizeMaterial);
        } else if (object.material) {
            object.material = colorizeMaterial(object.material, 0);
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
