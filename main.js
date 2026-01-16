import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js'; // 新增引入
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

// --- Global Configuration & State ---
const params = {
    birdCount: 150,
    baseSpeed: 1.5,
    hoverTime: 6.0,       // 增加到6秒，让disperse mode持续时间更长
    disperseRange: 150,   
    startleDist: 60,      
    startleForce: 2.0,    
    cohesion: 0.02,       
    vortexHeight: 50,     // 新增: 涡流垂直厚度参数
    showSkybox: true,     // 新增: 是否显示天空球
    mouseDetectionRange: 200  // 新增: 鼠标检测范围（降低灵敏度）
};

const state = {
    currentMode: 'recall', 
    previousMode: 'recall',  // 新增: 上一个模式，用于检测模式切换
    lastMouseMoveTime: 0,
    lastClickTime: 0,  // 新增: 最后一次点击时间
    mouseVelocity: new THREE.Vector3(),
    time: 0,
    isMouseNearBirds: false,  // 新增: 鼠标是否靠近鸟群
    modeTransitionTime: 0  // 新增: 模式切换后的时间
};

// --- Scene Setup ---
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x000000, 0.001);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 2000);
camera.position.set(0, 0, 400);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); // alpha: true 允许透明以便调试
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(window.devicePixelRatio);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
document.getElementById('canvas-container').appendChild(renderer.domElement);

// Lighting
const ambientLight = new THREE.AmbientLight(0x404040, 2);
scene.add(ambientLight);
const dirLight = new THREE.DirectionalLight(0xffffff, 2);
dirLight.position.set(100, 100, 100);
dirLight.castShadow = true;
scene.add(dirLight);

// Controls
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.enablePan = false;
controls.minDistance = 100;
controls.maxDistance = 1000;

// Mouse Tracking
const mouse = new THREE.Vector2(-9999, -9999);
const raycaster = new THREE.Raycaster();
const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const mouseWorld = new THREE.Vector3();

// --- Environment & Skybox (新增) ---
const exrLoader = new EXRLoader();
const pmremGenerator = new THREE.PMREMGenerator(renderer);
pmremGenerator.compileEquirectangularShader();
let envMapTexture = null;

function loadSkybox(url) {
    exrLoader.load(url, (texture) => {
        texture.mapping = THREE.EquirectangularReflectionMapping;
        const renderTarget = pmremGenerator.fromEquirectangular(texture);
        envMapTexture = renderTarget.texture;
        
        // 设置环境光反射
        scene.environment = envMapTexture;
        
        // 根据开关设置背景
        if (params.showSkybox) {
            scene.background = envMapTexture;
        }
        
        texture.dispose();
    }, undefined, (err) => {
        console.warn('Skybox load error (normal if no file selected):', err);
    });
}

// 尝试加载默认天空球 (如果同目录下有的话)
// 你可以通过界面上的 Browse 按钮加载本地 .exr
loadSkybox('./skyhdr2.exr');

function updateSkyboxVisibility() {
    if (params.showSkybox && envMapTexture) {
        scene.background = envMapTexture;
    } else {
        scene.background = new THREE.Color(0x000000);
    }
}

// --- Birds Logic ---
const birds = [];
let birdModel = null;
let birdAnimations = null;

class Bird {
    constructor(model) {
        this.position = new THREE.Vector3(
            (Math.random() - 0.5) * 800,
            (Math.random() - 0.5) * 600,
            (Math.random() - 0.5) * 400
        );
        this.velocity = new THREE.Vector3(Math.random()-0.5, Math.random()-0.5, Math.random()-0.5).normalize();
        this.acceleration = new THREE.Vector3();
        
        this.isStartled = false;
        this.startleTimer = 0;
        // 增加一个相位偏移，让每只鸟在垂直波动时不同步
        this.phaseOffset = Math.random() * Math.PI * 2;
        // 新增: 模式过渡相关
        this.transitionTimer = 0;  // 模式切换后的过渡时间
        this.lastMode = 'recall';  // 记录上一个模式
        this.disperseVelocity = null;  // 保存disperse mode结束时的速度方向，用于平滑过渡
        
        if (model) {
            this.mesh = SkeletonUtils.clone(model);
            this.mesh.scale.set(2.5, 2.5, 2.5);
            
            this.mesh.traverse((child) => {
                if (child.isMesh) {
                    child.castShadow = true;
                    child.receiveShadow = true;
                    child.material = new THREE.MeshStandardMaterial({
                        color: 0xffffff,
                        emissive: 0x4facfe,
                        emissiveIntensity: 0.2,
                        roughness: 0.4,
                        metalness: 0.6
                    });
                }
            });

            if (birdAnimations && birdAnimations.length > 0) {
                this.mixer = new THREE.AnimationMixer(this.mesh);
                this.action = this.mixer.clipAction(birdAnimations[0]);
                this.action.timeScale = 2.0 + Math.random();
                this.action.play();
                this.mixer.update(Math.random() * 10);
            }
        } else {
            const geo = new THREE.ConeGeometry(4, 12, 5);
            geo.rotateX(Math.PI / 2);
            this.mesh = new THREE.Mesh(geo, new THREE.MeshNormalMaterial());
        }
        
        scene.add(this.mesh);
    }

    update(delta, time) {
        this.acceleration.set(0, 0, 0);

        // 检测模式切换
        if (this.lastMode !== state.currentMode) {
            this.transitionTimer = 0;  // 重置过渡计时器
            // 如果从disperse切换到recall，保存当前速度方向作为惯性参考
            if (this.lastMode === 'disperse' && state.currentMode === 'recall' && this.velocity.length() > 0) {
                this.disperseVelocity = this.velocity.clone().normalize();
            }
            this.lastMode = state.currentMode;
        } else {
            this.transitionTimer += delta;  // 更新过渡时间
        }

        if (this.isStartled) {
            this.updateStartle(delta);
        } else if (state.currentMode === 'recall') {
            this.updateVortex(time, delta);
        } else {
            this.updateDisperse();
        }

        this.acceleration.clampLength(0, 3); // 增加最大加速度限制，让散开更明显
        this.velocity.add(this.acceleration);
        
        let maxSpeed = params.baseSpeed;
        if (this.isStartled) maxSpeed *= 3.0; // 增加惊吓时的速度
        if (state.currentMode === 'recall') maxSpeed *= 1.2;
        if (state.currentMode === 'disperse') maxSpeed *= 2.0; // disperse mode时增加速度

        this.velocity.clampLength(0, maxSpeed);
        this.position.add(this.velocity);

        const targetRotation = new THREE.Matrix4().lookAt(this.velocity, new THREE.Vector3(0,0,0), new THREE.Vector3(0,1,0));
        this.mesh.position.copy(this.position);
        
        const lookTarget = this.position.clone().add(this.velocity);
        this.mesh.lookAt(lookTarget);

        if (this.mixer) {
            const speedRatio = this.velocity.length() / params.baseSpeed;
            this.mixer.update(delta * speedRatio);
        }
    }

    updateVortex(time, delta) {
        const center = new THREE.Vector3(0, 0, 0);
        const toCenter = center.clone().sub(this.position);
        const distToCenter = toCenter.length();
        
        // 设置目标半径范围，防止鸟群过度聚集
        const minRadius = 80;  // 最小半径，防止聚集到中心
        const targetRadius = 150;  // 目标半径
        const maxRadius = 300;  // 最大半径
        
        // 计算过渡因子：从disperse切换到recall时，逐渐增强向心力
        // 增加过渡持续时间到4秒，让转弯更平滑
        const transitionDuration = 4.0;  // 过渡持续时间（秒）
        const transitionFactor = Math.min(this.transitionTimer / transitionDuration, 1.0);
        
        // 使用分段缓动函数，让过渡更自然
        let smoothFactor;
        if (transitionFactor < 0.3) {
            // 前30%：几乎不应用向心力，保持当前方向（惯性阶段）
            smoothFactor = transitionFactor / 0.3 * 0.1;  // 0到0.1
        } else if (transitionFactor < 0.7) {
            // 30%-70%：逐渐增强轨道力，开始转弯（转弯阶段）
            const turnFactor = (transitionFactor - 0.3) / 0.4;  // 0到1
            smoothFactor = 0.1 + turnFactor * 0.4;  // 0.1到0.5
        } else {
            // 70%-100%：逐渐增强向心力，飞回中心（回归阶段）
            const returnFactor = (transitionFactor - 0.7) / 0.3;  // 0到1
            smoothFactor = 0.5 + returnFactor * 0.5;  // 0.5到1.0
        }
        
        // 1. Vortex Tangent Force
        const tangent = new THREE.Vector3().crossVectors(toCenter, new THREE.Vector3(0, 1, 0)).normalize();
        
        const pulse = Math.sin(time * 0.5) * 0.5 + 0.5;
        
        // 轨道力：在转弯阶段（30%-70%）增强，帮助鸟自然转弯
        let orbitStrength = 0.05;
        if (transitionFactor >= 0.3 && transitionFactor < 0.7) {
            const turnPhase = (transitionFactor - 0.3) / 0.4;  // 0到1
            orbitStrength = 0.05 + turnPhase * 0.1;  // 在转弯阶段增强轨道力
        }
        const orbitForce = tangent.multiplyScalar(orbitStrength * smoothFactor);
        
        // 向心力：根据距离中心的距离动态调整，防止过度聚集
        let cohesionStrength = params.cohesion * (0.5 + pulse) * smoothFactor;
        
        // 如果鸟太靠近中心（小于最小半径），减少或反转向心力
        if (distToCenter < minRadius) {
            // 太靠近中心，施加排斥力
            const tooCloseFactor = distToCenter / minRadius;  // 0到1
            cohesionStrength *= -0.5 * (1 - tooCloseFactor);  // 排斥力，越近越强
        } else if (distToCenter < targetRadius) {
            // 在目标半径内，减少向心力
            const closeFactor = (distToCenter - minRadius) / (targetRadius - minRadius);  // 0到1
            cohesionStrength *= 0.3 + 0.7 * closeFactor;  // 从30%到100%
        } else if (distToCenter > maxRadius) {
            // 超出最大半径，增强向心力
            cohesionStrength *= 1.5;
        }
        
        let cohesionForce = toCenter.normalize().multiplyScalar(cohesionStrength);
        
        // --- 垂直偏差控制 ---
        const targetY = Math.sin(time + this.phaseOffset) * params.vortexHeight;
        const verticalForce = new THREE.Vector3(0, (targetY - this.position.y) * 0.01 * smoothFactor, 0);

        // 在过渡早期和中期，如果鸟还在远离中心，进一步减少向心力
        if (transitionFactor < 0.7 && this.velocity.length() > 0) {
            const velocityDir = this.velocity.clone().normalize();
            const toCenterDir = toCenter.normalize();
            const dot = velocityDir.dot(toCenterDir);
            
            // 如果鸟正在远离中心（dot < 0），减少向心力
            if (dot < 0) {
                const awayFactor = Math.abs(dot);  // 远离程度 (0-1)
                // 在过渡早期，几乎完全消除向心力
                if (transitionFactor < 0.3) {
                    cohesionForce.multiplyScalar(0.1);  // 几乎不拉回
                } else {
                    // 在转弯阶段，逐渐恢复向心力
                    const reductionFactor = 1 - awayFactor * 0.6;
                    cohesionForce.multiplyScalar(reductionFactor);
                }
            }
        }
        
        // 如果有保存的disperse速度方向，在过渡早期添加惯性力，让鸟保持原方向
        if (this.disperseVelocity && transitionFactor < 0.4) {
            const inertiaFactor = 1 - (transitionFactor / 0.4);  // 1到0
            const inertiaForce = this.disperseVelocity.clone().multiplyScalar(0.02 * inertiaFactor);
            this.acceleration.add(inertiaForce);
        }

        this.acceleration.add(orbitForce);
        this.acceleration.add(cohesionForce);
        this.acceleration.add(verticalForce);

        // 随机扰动：在过渡期间减少，让转向更平滑
        const randomScale = 0.05 * (0.2 + 0.8 * smoothFactor);
        this.acceleration.x += (Math.random() - 0.5) * randomScale;
        this.acceleration.y += (Math.random() - 0.5) * randomScale;
        this.acceleration.z += (Math.random() - 0.5) * randomScale;
        
        // 过渡完成后，清除保存的速度方向
        if (transitionFactor >= 1.0) {
            this.disperseVelocity = null;
        }
    }

    updateDisperse() {
        const distToMouse = this.position.distanceTo(mouseWorld);
        const toMouse = mouseWorld.clone().sub(this.position);
        const repelDir = toMouse.normalize();

        if (distToMouse < params.startleDist) {
            this.isStartled = true;
            this.startleTimer = 1.0;
            
            // 增强惊吓效果：向各个方向明显散开
            const direction = this.position.clone().sub(mouseWorld);
            
            // 根据鸟相对于鼠标的位置，向6个方向（+x, -x, +y, -y, +z, -z）散开
            const axisDir = new THREE.Vector3();
            if (Math.abs(direction.x) > Math.abs(direction.y) && Math.abs(direction.x) > Math.abs(direction.z)) {
                axisDir.set(direction.x > 0 ? 1 : -1, 0, 0);
            } else if (Math.abs(direction.y) > Math.abs(direction.z)) {
                axisDir.set(0, direction.y > 0 ? 1 : -1, 0);
            } else {
                axisDir.set(0, 0, direction.z > 0 ? 1 : -1);
            }
            
            // 添加随机震动方向
            axisDir.x += (Math.random() - 0.5) * 0.8;
            axisDir.y += (Math.random() - 0.5) * 0.8;
            axisDir.z += (Math.random() - 0.5) * 0.8;
            axisDir.normalize();
            
            // 增强散开力度
            this.velocity.add(axisDir.multiplyScalar(params.startleForce * 2.5));
            return;
        }

        if (distToMouse < params.disperseRange) {
            // 计算排斥方向（从鼠标指向鸟）
            const force = (1.0 - distToMouse / params.disperseRange);
            
            // 增强散开力，让效果更明显
            const baseForce = force * 0.4; // 从0.15增加到0.4
            this.acceleration.add(repelDir.multiplyScalar(baseForce));
            
            // 添加震动加速效果：向各个方向震动
            const shakeIntensity = force * 0.3; // 震动强度随距离变化
            const shakeDir = new THREE.Vector3(
                (Math.random() - 0.5) * 2,
                (Math.random() - 0.5) * 2,
                (Math.random() - 0.5) * 2
            ).normalize();
            
            // 确保震动方向是远离鼠标的
            if (shakeDir.dot(repelDir) < 0) {
                shakeDir.negate();
            }
            
            this.acceleration.add(shakeDir.multiplyScalar(shakeIntensity));
            
            // 额外的随机震动，让散开更明显
            this.acceleration.add(new THREE.Vector3(
                (Math.random() - 0.5) * 0.2 * force,
                (Math.random() - 0.5) * 0.2 * force,
                (Math.random() - 0.5) * 0.2 * force
            ));
        } else {
            // 远离鼠标范围后，轻微返回中心
            const center = new THREE.Vector3(0, 0, 0);
            const gentleReturn = center.sub(this.position).normalize().multiplyScalar(0.005);
            this.acceleration.add(gentleReturn);
            
            this.acceleration.add(new THREE.Vector3(
                (Math.random() - 0.5) * 0.02,
                (Math.random() - 0.5) * 0.02,
                (Math.random() - 0.5) * 0.02
            ));
        }
    }

    updateStartle(delta) {
        this.startleTimer -= delta;
        if (this.startleTimer <= 0) {
            this.isStartled = false;
        }
        this.acceleration.add(new THREE.Vector3(
            (Math.random() - 0.5) * 0.5,
            (Math.random() - 0.5) * 0.5,
            (Math.random() - 0.5) * 0.5
        ));
    }

    dispose() {
        scene.remove(this.mesh);
        if (this.mesh.geometry) this.mesh.geometry.dispose();
    }
}

// --- Management Functions ---

// 检测鼠标是否靠近任何鸟
function checkMouseNearBirds() {
    if (birds.length === 0) return false;
    
    let minDist = Infinity;
    for (let bird of birds) {
        const dist = bird.position.distanceTo(mouseWorld);
        if (dist < minDist) {
            minDist = dist;
        }
    }
    
    // 只有当鼠标在检测范围内时才返回true（降低灵敏度）
    return minDist < params.mouseDetectionRange;
}

function updateBirdCount() {
    const diff = params.birdCount - birds.length;
    
    if (diff > 0) {
        for (let i = 0; i < diff; i++) {
            birds.push(new Bird(birdModel));
        }
    } else if (diff < 0) {
        for (let i = 0; i < Math.abs(diff); i++) {
            const bird = birds.pop();
            bird.dispose();
        }
    }
}

// --- Input Handling ---

window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

document.addEventListener('mousemove', (e) => {
    mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
    mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;

    raycaster.setFromCamera(mouse, camera);
    const intersect = new THREE.Vector3();
    raycaster.ray.intersectPlane(plane, intersect);
    mouseWorld.copy(intersect);

    const cursor = document.getElementById('custom-cursor');
    if (cursor) {
        cursor.style.left = e.clientX + 'px';
        cursor.style.top = e.clientY + 'px';
    }
    
    state.lastMouseMoveTime = Date.now();
});

// 添加点击事件监听器
document.addEventListener('click', (e) => {
    // 更新鼠标位置（点击时也更新）
    mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
    mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;

    raycaster.setFromCamera(mouse, camera);
    const intersect = new THREE.Vector3();
    raycaster.ray.intersectPlane(plane, intersect);
    mouseWorld.copy(intersect);
    
    // 更新光标位置
    const cursor = document.getElementById('custom-cursor');
    if (cursor) {
        cursor.style.left = e.clientX + 'px';
        cursor.style.top = e.clientY + 'px';
    }
    
    // 记录点击时间
    state.lastClickTime = Date.now();
});

const setupUI = () => {
    const bindSlider = (id, paramKey, displayId, suffix = '') => {
        const el = document.getElementById(id);
        const display = document.getElementById(displayId);
        el.addEventListener('input', (e) => {
            params[paramKey] = parseFloat(e.target.value);
            display.innerText = params[paramKey] + suffix;
            
            if (paramKey === 'birdCount') updateBirdCount();
        });
    };

    bindSlider('param-count', 'birdCount', 'val-count');
    bindSlider('param-speed', 'baseSpeed', 'val-speed');
    bindSlider('param-hover', 'hoverTime', 'val-hover', 's');
    bindSlider('param-range', 'disperseRange', 'val-range');
    bindSlider('param-startle', 'startleForce', 'val-startle');
    bindSlider('param-cohesion', 'cohesion', 'val-cohesion');
    // 绑定新滑块
    bindSlider('param-vheight', 'vortexHeight', 'val-vheight');

    // 绑定 Skybox 控件
    document.getElementById('chk-skybox').addEventListener('change', (e) => {
        params.showSkybox = e.target.checked;
        updateSkyboxVisibility();
    });

    document.getElementById('file-sky').addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (file) {
            const url = URL.createObjectURL(file);
            loadSkybox(url);
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key.toLowerCase() === 'h') {
            document.getElementById('controls').classList.toggle('hidden');
        }
    });
};

// --- Initialization ---

const fbxLoader = new FBXLoader();

// 6秒后淡出loading screen
setTimeout(() => {
    const loadingScreen = document.getElementById('loading-screen');
    if (loadingScreen) {
        loadingScreen.style.opacity = 0;
        setTimeout(() => {
            loadingScreen.style.display = 'none';
        }, 2500); // 淡出时间延长到2.5秒
    }
}, 6000);

fbxLoader.load('./bird.fbx', (object) => {
    birdModel = object;
    if (object.animations.length) birdAnimations = object.animations;

    updateBirdCount(); 
    setupUI();
    animate();
});

// --- Main Loop ---

const clock = new THREE.Clock();

function animate() {
    requestAnimationFrame(animate);

    const delta = clock.getDelta();
    const now = Date.now();
    state.time = clock.getElapsedTime();

    // 计算距离上次点击的时间
    const timeSinceClick = state.lastClickTime > 0 ? (now - state.lastClickTime) / 1000 : Infinity;
    
    // 检测鼠标是否靠近鸟群（降低灵敏度）
    state.isMouseNearBirds = checkMouseNearBirds();
    
    // 更新previousMode用于检测模式切换
    state.previousMode = state.currentMode;
    
    // 判断是否应该进入disperse mode的条件：
    // 1. 必须点击过（lastClickTime > 0）
    // 2. 距离点击时间在hoverTime内（timeSinceClick <= hoverTime）
    // 注意：一旦点击后进入disperse mode，在6秒内保持disperse mode，不受鼠标位置影响
    const shouldDisperse = state.lastClickTime > 0 && 
                           timeSinceClick <= params.hoverTime;
    
    const cursor = document.getElementById('custom-cursor');
    
    if (shouldDisperse) {
        state.currentMode = 'disperse';
        document.getElementById('mode-text').innerText = "Disperse Mode (Interactive)";
        document.getElementById('mode-indicator').style.backgroundColor = "#ff6b6b"; 
        // 添加disperse class来改变光标颜色为红色
        cursor.classList.add('disperse');
    } else {
        // 其他所有情况都进入recall mode
        state.currentMode = 'recall';
        document.getElementById('mode-text').innerText = "Recall Mode (Vortex)";
        document.getElementById('mode-indicator').style.backgroundColor = "#4facfe"; 
        // 移除disperse class，恢复蓝色
        cursor.classList.remove('disperse');
    }
    
    // 如果模式切换，重置过渡时间
    if (state.previousMode !== state.currentMode) {
        state.modeTransitionTime = 0;
    } else {
        state.modeTransitionTime += delta;
    }

    birds.forEach(bird => bird.update(delta, state.time));

    controls.update();
    renderer.render(scene, camera);
}