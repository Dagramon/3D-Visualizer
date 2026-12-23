import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutlinePass } from 'three/addons/postprocessing/OutlinePass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

export class Viewer {
    constructor(container, onSelect) {
        this.container = container;
        this.onSelect = onSelect;

        this.scene = new THREE.Scene();
        this.scene.background = this.createBackdropTexture();

        this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
        this.camera.position.set(6, 4, 6);

        this.renderer = new THREE.WebGLRenderer({ antialias: true });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        this.renderer.shadowMap.enabled = false;
        this.container.appendChild(this.renderer.domElement);

        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;

        this.scene.add(new THREE.AmbientLight(0xffffff, 1.5));
        const light = new THREE.DirectionalLight(0xffffff, 1.5);
        light.position.set(5, 8, 6);
        this.scene.add(light);

        this.composer = new EffectComposer(this.renderer);
        this.composer.addPass(new RenderPass(this.scene, this.camera));

        this.outlinePass = new OutlinePass(new THREE.Vector2(1, 1), this.scene, this.camera);
        this.outlinePass.edgeStrength = 4;
        this.outlinePass.edgeThickness = 1.5;
        this.outlinePass.edgeGlow = 0;
        this.outlinePass.visibleEdgeColor.set(0xff0000);
        this.outlinePass.hiddenEdgeColor.set(0x8b0000);

        this.outlinePass.overlayMaterial.blending = THREE.NormalBlending;
        this.outlinePass.overlayMaterial.transparent = true;
        this.outlinePass.overlayMaterial.depthTest = false;
        this.outlinePass.overlayMaterial.depthWrite = false;

        this.composer.addPass(this.outlinePass);
        this.composer.addPass(new OutputPass());

        this.raycaster = new THREE.Raycaster();
        this.pointer = new THREE.Vector2();
        this.pointerStart = null;

        this.modelRoot = null;
        this.parts = [];
        this.selected = null;
        this.gridGuides = null;
        this.gridBox = null;
        this.gridMode = false;
        this.explodeFactor = 0;
        this.focusedPart = null;
        this.focusCenter = new THREE.Vector3();

        this.renderer.domElement.addEventListener('pointerdown', (event) => {
            this.pointerStart = { x: event.clientX, y: event.clientY };
        });
        this.renderer.domElement.addEventListener('pointerup', (event) => this.handlePointerUp(event));
        this.renderer.domElement.addEventListener('dblclick', (event) => this.handleDoubleClick(event));
        const onResize = () => {
            this.resize();
            this.refitCamera();
        };
        window.addEventListener('resize', onResize);
        window.visualViewport?.addEventListener('resize', onResize);

        if (typeof ResizeObserver !== 'undefined') {
            this.resizeObserver = new ResizeObserver(onResize);
            this.resizeObserver.observe(this.container);
        }

        this.resize();
        this.animate();
    }

    createBackdropTexture() {
        const canvas = document.createElement('canvas');
        canvas.width = 512;
        canvas.height = 512;
        const context = canvas.getContext('2d');
        const gradient = context.createRadialGradient(256, 225, 30, 256, 256, 380);
        gradient.addColorStop(0, '#ffffff');
        gradient.addColorStop(0.55, '#faf8ff');
        gradient.addColorStop(1, '#efe9fa');
        context.fillStyle = gradient;
        context.fillRect(0, 0, 512, 512);

        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        return texture;
    }

    setModel(root, parts) {
        this.clearModel();

        this.modelRoot = root;
        this.parts = parts;
        this.scene.add(root);

        this.computeExplodeVectors();
        this.computeGridLayout();
        this.fitCamera();
        this.select(null);
    }

    clearModel() {
        if (this.gridGuides) {
            this.scene.remove(this.gridGuides);
            this.gridGuides.geometry.dispose();
            this.gridGuides.material.dispose();
            this.gridGuides = null;
        }

        this.gridBox = null;
        this.gridMode = false;
        this.explodeFactor = 0;

        if (!this.modelRoot) return;

        this.scene.remove(this.modelRoot);
        this.modelRoot.traverse((object) => {
            if (!object.isMesh) return;
            object.geometry?.dispose();
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            materials.filter(Boolean).forEach((material) => material.dispose());
        });

        this.modelRoot = null;
        this.parts = [];
        this.selected = null;
        this.focusedPart = null;
        if (this.outlinePass) this.outlinePass.selectedObjects = [];
    }

    computeExplodeVectors() {
        if (!this.modelRoot || this.parts.length === 0) return;

        this.modelRoot.updateMatrixWorld(true);
        const modelBox = new THREE.Box3().setFromObject(this.modelRoot);
        const center = modelBox.getCenter(new THREE.Vector3());
        const size = modelBox.getSize(new THREE.Vector3());
        const modelRadius = Math.max(size.x, size.y, size.z) / 2;

        if (modelRadius <= 0) {
            this.parts.forEach((part) => {
                part.explodePosition = part.basePosition.clone();
            });
            return;
        }

        const items = this.parts.map((part, index) => {
            const box = new THREE.Box3().setFromObject(part.mesh);
            const partSize = box.getSize(new THREE.Vector3());
            return {
                part,
                index,
                center: box.getCenter(new THREE.Vector3()),
                half: partSize.clone().multiplyScalar(0.5),
                radius: Math.max(partSize.x, partSize.y, partSize.z) / 2,
            };
        });

        // Крупная деталь в центре сборки остаётся на месте и служит опорой для разборки.
        const nearCenterLimit = modelRadius * 0.1;
        const clusterLimit = modelRadius * 0.35;
        const pickLargest = (list) => list.reduce(
            (largest, item) => (!largest || item.radius > largest.radius ? item : largest),
            null,
        );
        const nearCenter = items.filter((item) => item.center.distanceTo(center) <= nearCenterLimit);
        const baseItem = pickLargest(nearCenter.length
            ? nearCenter
            : items.filter((item) => item.center.distanceTo(center) <= clusterLimit));
        const clusterItems = items.filter((item) => item.center.distanceTo(center) <= clusterLimit);

        // Разборку строим в плоскости начального вида: так детали не перекрывают
        // друг друга на экране и гарантированно расходятся по габаритам.
        const viewDirection = new THREE.Vector3(1, 0.8, 1).normalize();
        const screenRight = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), viewDirection).normalize();
        const screenUp = new THREE.Vector3().crossVectors(viewDirection, screenRight).normalize();

        items.forEach((item) => {
            const offset = item.center.clone().sub(center);
            const half = item.half;
            item.screen = new THREE.Vector2(offset.dot(screenRight), offset.dot(screenUp));
            item.halfScreen = new THREE.Vector2(
                Math.abs(screenRight.x) * half.x + Math.abs(screenRight.y) * half.y + Math.abs(screenRight.z) * half.z,
                Math.abs(screenUp.x) * half.x + Math.abs(screenUp.y) * half.y + Math.abs(screenUp.z) * half.z,
            );
            item.direction = null;
        });

        // Детали из центральной группы раскладываем по окружности,
        // сохраняя их взаимный порядок слева направо.
        const centeredItems = clusterItems
            .filter((item) => item !== baseItem)
            .map((item) => ({
                item,
                angle: item.screen.length() > modelRadius * 0.02 ? Math.atan2(item.screen.y, item.screen.x) : null,
            }))
            .sort((a, b) => {
                if (a.angle !== null && b.angle !== null) return a.angle - b.angle;
                if (a.angle === null && b.angle === null) {
                    return b.item.radius - a.item.radius || a.item.index - b.item.index;
                }
                return a.angle === null ? 1 : -1;
            });

        centeredItems.forEach(({ item }, order) => {
            const angle = (order / centeredItems.length) * Math.PI * 2;
            item.direction = new THREE.Vector2(Math.cos(angle), Math.sin(angle));
        });

        items.forEach((item) => {
            if (item === baseItem) return;
            if (item.direction) return;
            item.direction = item.screen.lengthSq() > 1e-12
                ? item.screen.clone().normalize()
                : new THREE.Vector2(1, 0);
        });

        const gap = Math.max(modelRadius * 0.12, 0.05);
        const minTravel = Math.max(modelRadius * 0.3, 0.05);

        // Ближайшая точка выхода луча из расширенного прямоугольника уже размещённой детали.
        const rayRectExit = (origin, direction, min, max) => {
            let tMin = -Infinity;
            let tMax = Infinity;

            for (const axis of ['x', 'y']) {
                if (Math.abs(direction[axis]) < 1e-8) {
                    if (origin[axis] < min[axis] || origin[axis] > max[axis]) return null;
                    continue;
                }

                let t1 = (min[axis] - origin[axis]) / direction[axis];
                let t2 = (max[axis] - origin[axis]) / direction[axis];
                if (t1 > t2) [t1, t2] = [t2, t1];

                tMin = Math.max(tMin, t1);
                tMax = Math.min(tMax, t2);
                if (tMin > tMax) return null;
            }

            return tMax < 0 ? null : tMax;
        };

        const placedRects = [];
        const orderedItems = [
            ...(baseItem ? [baseItem] : []),
            ...items
                .filter((item) => item !== baseItem)
                .sort((a, b) => b.radius - a.radius || a.index - b.index),
        ];

        orderedItems.forEach((item) => {
            if (item === baseItem) {
                item.targetScreen = item.screen.clone();
                item.target = item.center.clone();
                placedRects.push({
                    minX: item.screen.x - item.halfScreen.x,
                    minY: item.screen.y - item.halfScreen.y,
                    maxX: item.screen.x + item.halfScreen.x,
                    maxY: item.screen.y + item.halfScreen.y,
                });
                return;
            }

            let distance = minTravel;
            const expandedMin = { x: 0, y: 0 };
            const expandedMax = { x: 0, y: 0 };

            placedRects.forEach((rect) => {
                expandedMin.x = rect.minX - item.halfScreen.x - gap;
                expandedMin.y = rect.minY - item.halfScreen.y - gap;
                expandedMax.x = rect.maxX + item.halfScreen.x + gap;
                expandedMax.y = rect.maxY + item.halfScreen.y + gap;
                const exitDistance = rayRectExit(item.screen, item.direction, expandedMin, expandedMax);
                if (exitDistance !== null) {
                    distance = Math.max(distance, exitDistance + 0.001);
                }
            });

            item.targetScreen = item.screen.clone().addScaledVector(item.direction, distance);
            const shift = item.targetScreen.clone().sub(item.screen);
            item.target = item.center.clone()
                .addScaledVector(screenRight, shift.x)
                .addScaledVector(screenUp, shift.y);
            placedRects.push({
                minX: item.targetScreen.x - item.halfScreen.x,
                minY: item.targetScreen.y - item.halfScreen.y,
                maxX: item.targetScreen.x + item.halfScreen.x,
                maxY: item.targetScreen.y + item.halfScreen.y,
            });
        });

        items.forEach((item) => {
            const mesh = item.part.mesh;
            const parent = mesh.parent ?? this.modelRoot;
            const baseLocal = parent.worldToLocal(item.center.clone());
            const targetLocal = parent.worldToLocal(item.target.clone());
            item.part.explodePosition = item.part.basePosition.clone().add(targetLocal.sub(baseLocal));
        });
    }

    computeGridLayout() {
        if (!this.modelRoot || this.parts.length === 0) return;

        this.modelRoot.updateMatrixWorld(true);
        const modelBox = new THREE.Box3().setFromObject(this.modelRoot);
        const center = modelBox.getCenter(new THREE.Vector3());
        const modelSize = modelBox.getSize(new THREE.Vector3());

        let maxWidth = 0;
        let maxHeight = 0;
        this.parts.forEach((part) => {
            const size = new THREE.Box3().setFromObject(part.mesh).getSize(new THREE.Vector3());
            maxWidth = Math.max(maxWidth, size.x);
            maxHeight = Math.max(maxHeight, size.y);
        });

        const columns = this.parts.length <= 4 ? this.parts.length : Math.ceil(Math.sqrt(this.parts.length));
        const rows = Math.ceil(this.parts.length / columns);
        const cellWidth = Math.max(maxWidth * 1.35, 1.2);
        const cellHeight = Math.max(maxHeight * 1.35, 1.2);
        const gridWidth = columns * cellWidth;
        const gridHeight = rows * cellHeight;
        const minX = center.x - gridWidth / 2;
        const maxY = center.y + gridHeight / 2;
        const depth = Math.max(modelSize.z, 1);

        this.parts.forEach((part, index) => {
            const column = index % columns;
            const row = Math.floor(index / columns);
            const targetWorld = new THREE.Vector3(
                minX + cellWidth * (column + 0.5),
                maxY - cellHeight * (row + 0.5),
                center.z,
            );

            const size = new THREE.Box3().setFromObject(part.mesh).getSize(new THREE.Vector3());
            const factor = Math.min(
                1,
                (cellWidth * 0.8) / Math.max(size.x, 0.001),
                (cellHeight * 0.8) / Math.max(size.y, 0.001),
            );

            part.baseScale = part.mesh.scale.clone();
            part.gridScale = part.baseScale.clone().multiplyScalar(factor);

            const geometry = part.mesh.geometry;
            if (!geometry.boundingBox) geometry.computeBoundingBox();
            const localCenter = geometry.boundingBox.getCenter(new THREE.Vector3());
            const targetLocal = part.mesh.parent.worldToLocal(targetWorld.clone());
            part.gridPosition = targetLocal.sub(localCenter.multiply(part.gridScale));
        });

        const guideZ = center.z - depth / 2 - 0.1;
        const points = [];
        for (let row = 0; row < rows; row++) {
            for (let column = 0; column < columns; column++) {
                const x0 = minX + column * cellWidth;
                const x1 = x0 + cellWidth;
                const y1 = maxY - row * cellHeight;
                const y0 = y1 - cellHeight;
                points.push(
                    new THREE.Vector3(x0, y0, guideZ), new THREE.Vector3(x1, y0, guideZ),
                    new THREE.Vector3(x1, y0, guideZ), new THREE.Vector3(x1, y1, guideZ),
                    new THREE.Vector3(x1, y1, guideZ), new THREE.Vector3(x0, y1, guideZ),
                    new THREE.Vector3(x0, y1, guideZ), new THREE.Vector3(x0, y0, guideZ),
                );
            }
        }

        const geometry = new THREE.BufferGeometry().setFromPoints(points);
        const material = new THREE.LineBasicMaterial({ color: 0xc9bdea });
        this.gridGuides = new THREE.LineSegments(geometry, material);
        this.gridGuides.visible = false;
        this.scene.add(this.gridGuides);

        this.gridBox = new THREE.Box3(
            new THREE.Vector3(minX - 0.2, center.y - gridHeight / 2 - 0.2, guideZ - 0.1),
            new THREE.Vector3(minX + gridWidth + 0.2, center.y + gridHeight / 2 + 0.2, center.z + depth / 2 + 0.1),
        );
    }

    setExplode(factor, gridMode = this.gridMode) {
        this.gridMode = gridMode;
        this.explodeFactor = factor;
        const amount = gridMode ? Math.min(factor, 1) : factor;

        this.parts.forEach((part) => {
            if (gridMode && part.gridPosition && part.gridScale) {
                part.mesh.position.lerpVectors(part.basePosition, part.gridPosition, amount);
                part.mesh.scale.lerpVectors(part.baseScale, part.gridScale, amount);
            } else {
                const target = part.explodePosition ?? part.basePosition;
                part.mesh.position.lerpVectors(part.basePosition, target, factor);
                part.mesh.scale.copy(part.baseScale);
            }
        });

        this.modelRoot?.updateMatrixWorld(true);
        if (this.gridGuides) this.gridGuides.visible = gridMode && factor > 0.01;
        if (this.modelRoot && !this.focusedPart) {
            this.fitCamera(this.getFitBox());
        }
    }

    getFitBox() {
        if (this.gridMode && this.explodeFactor > 0.01 && this.gridBox) {
            return this.gridBox;
        }
        return this.modelRoot ? new THREE.Box3().setFromObject(this.modelRoot) : null;
    }

    setGridMode(enabled) {
        this.gridMode = enabled;
        this.setExplode(this.explodeFactor, enabled);
    }

    select(part, point = null) {
        this.selected = part ?? null;
        this.outlinePass.selectedObjects = this.selected ? [this.selected.mesh] : [];
        this.onSelect?.(this.selected, point);
    }

    selectById(id, point = null) {
        this.select(this.parts.find((part) => part.id === id) ?? null, point);
    }

    pickPart(event) {
        if (this.parts.length === 0) return null;

        const rect = this.renderer.domElement.getBoundingClientRect();
        this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

        this.raycaster.setFromCamera(this.pointer, this.camera);
        const hits = this.raycaster.intersectObjects(this.parts.map((part) => part.mesh), false);
        if (hits.length === 0) return null;

        return this.parts.find((part) => part.mesh === hits[0].object) ?? null;
    }

    focusOnPart(part) {
        if (!part) return;

        this.focusedPart = part;
        this.modelRoot?.updateMatrixWorld(true);

        const box = new THREE.Box3().setFromObject(part.mesh);
        if (box.isEmpty()) return;

        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const radius = Math.max(size.x, size.y, size.z, 1) / 2;
        const halfFov = THREE.MathUtils.degToRad(this.camera.fov / 2);
        const distance = (radius / Math.tan(halfFov)) * 2.2;

        const direction = this.camera.position.clone().sub(this.controls.target).normalize();
        if (direction.lengthSq() < 1e-6) direction.set(1, 0.8, 1).normalize();

        this.camera.position.copy(center).addScaledVector(direction, distance);
        this.focusCenter.copy(center);
        this.controls.target.copy(center);
        this.controls.update();
    }

    resetCamera() {
        this.focusedPart = null;
        this.fitCamera(this.getFitBox());
    }

    fitCamera(box = null, keepOrientation = false) {
        const targetBox = box ?? (this.modelRoot ? new THREE.Box3().setFromObject(this.modelRoot) : null);
        if (!targetBox || targetBox.isEmpty()) return;

        const center = targetBox.getCenter(new THREE.Vector3());
        const halfFov = THREE.MathUtils.degToRad(this.camera.fov / 2);
        const tanV = Math.tan(halfFov);
        const tanH = tanV * this.camera.aspect;

        let direction;
        if (keepOrientation) {
            direction = this.camera.position.clone().sub(this.controls.target);
            if (direction.lengthSq() < 1e-6) direction.set(1, 0.8, 1);
            direction.normalize();
        } else {
            direction = new THREE.Vector3(1, 0.8, 1).normalize();
        }

        const forward = direction.clone().negate();
        const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0));
        if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
        right.normalize();
        const up = new THREE.Vector3().crossVectors(right, forward).normalize();

        let distance = 0;
        for (let i = 0; i < 8; i++) {
            const offset = new THREE.Vector3(
                (i & 1) ? targetBox.max.x : targetBox.min.x,
                (i & 2) ? targetBox.max.y : targetBox.min.y,
                (i & 4) ? targetBox.max.z : targetBox.min.z,
            ).sub(center);
            const towardCamera = offset.dot(direction);
            const horizontal = Math.abs(offset.dot(right));
            const vertical = Math.abs(offset.dot(up));
            distance = Math.max(
                distance,
                towardCamera + horizontal / Math.max(tanH, 1e-4),
                towardCamera + vertical / Math.max(tanV, 1e-4),
            );
        }

        this.camera.position.copy(center).addScaledVector(direction, Math.max(distance * 1.12, 0.5));
        this.controls.target.copy(center);
        this.controls.update();
    }

    handlePointerUp(event) {
        if (!this.pointerStart) return;

        const moved = Math.hypot(event.clientX - this.pointerStart.x, event.clientY - this.pointerStart.y);
        this.pointerStart = null;
        if (moved > 4) return;

        const part = this.pickPart(event);
        this.select(part, part ? { x: event.clientX, y: event.clientY } : null);
    }

    handleDoubleClick(event) {
        this.focusOnPart(this.pickPart(event));
    }

    refitCamera() {
        if (!this.modelRoot || this.focusedPart) return;
        this.fitCamera(this.getFitBox(), true);
    }

    resize() {
        const width = this.container.clientWidth || 1;
        const height = this.container.clientHeight || 1;
        const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);

        this.renderer.setPixelRatio(pixelRatio);
        this.renderer.setSize(width, height, false);
        this.composer.setPixelRatio(pixelRatio);
        this.composer.setSize(width, height);

        this.camera.aspect = width / height;
        this.camera.updateProjectionMatrix();
    }

    animate() {
        requestAnimationFrame(() => this.animate());

        if (this.focusedPart) {
            this.modelRoot?.updateMatrixWorld(true);
            const box = new THREE.Box3().setFromObject(this.focusedPart.mesh);
            if (!box.isEmpty()) {
                const center = box.getCenter(new THREE.Vector3());
                this.camera.position.add(center.clone().sub(this.focusCenter));
                this.focusCenter.copy(center);
                this.controls.target.copy(center);
            }
        }

        this.controls.update();
        this.composer.render();
    }
}
