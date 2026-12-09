import {useEffect,useRef,useState} from 'react';
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {ConvexGeometry} from 'three/addons/geometries/ConvexGeometry.js';

export type TwinMarker={id:string;x:number;y:number;z:number;error:string;created_at:string;author:string};
type Point={x:number;y:number;z:number};

const PHI=(1+Math.sqrt(5))/2;
/** Truncated icosahedron (12 pentagon + 20 hexagon panels) with the given circumradius. */
function panelCage(radius:number){
 const seeds:[number,number,number][]=[[0,1,3*PHI],[1,2+PHI,2*PHI],[PHI,2,2*PHI+1]];const points:THREE.Vector3[]=[];
 for(const [a,b,c] of seeds)for(const sa of a?[-1,1]:[1])for(const sb of b?[-1,1]:[1])for(const sc of c?[-1,1]:[1])for(const [x,y,z] of [[a*sa,b*sb,c*sc],[b*sb,c*sc,a*sa],[c*sc,a*sa,b*sb]])points.push(new THREE.Vector3(x,y,z));
 const scale=radius/points[0].length();return new ConvexGeometry(points.map(p=>p.multiplyScalar(scale)));
}

/**
 * Issue marker: a violet crystal of glass pentagon/hexagon panels with bright edges, a counter-rotating
 * inner cage, a glowing camera-facing ring around a dark core, and a soft halo. Built from primitives,
 * so no extra assets. Glows use normal blending so they stay visible on the viewer's light background.
 * Every part carries the marker id so clicks anywhere on it select the marker.
 */
function buildCrystalMarker(size:number,markerId:string){
 const r=size*.95;const root=new THREE.Group();
 const cage=new THREE.Group();
 const shellGeometry=panelCage(r);
 const shell=new THREE.Mesh(shellGeometry,new THREE.MeshPhysicalMaterial({color:'#7c3aed',emissive:'#5b21b6',emissiveIntensity:.8,metalness:.1,roughness:.12,transparent:true,opacity:.42,side:THREE.DoubleSide,flatShading:true,depthWrite:false}));
 // Edge lines are decoration only. three.js gives lines a 1-unit click tolerance, which would swallow clicks around the marker.
 const noRaycast=()=>{};
 const shellEdges=new THREE.LineSegments(new THREE.EdgesGeometry(shellGeometry,10),new THREE.LineBasicMaterial({color:'#6d28d9'}));shellEdges.raycast=noRaycast;
 const innerGeometry=panelCage(r*.62);
 const inner=new THREE.Group();inner.rotation.set(.6,.4,0);
 const innerEdges=new THREE.LineSegments(new THREE.EdgesGeometry(innerGeometry,10),new THREE.LineBasicMaterial({color:'#8b5cf6'}));innerEdges.raycast=noRaycast;
 inner.add(new THREE.Mesh(innerGeometry,new THREE.MeshPhysicalMaterial({color:'#a78bfa',emissive:'#7c3aed',emissiveIntensity:.8,roughness:.15,transparent:true,opacity:.4,side:THREE.DoubleSide,flatShading:true,depthWrite:false})),innerEdges);
 cage.add(shell,shellEdges,inner);
 const core=new THREE.Mesh(new THREE.SphereGeometry(r*.3,20,14),new THREE.MeshBasicMaterial({color:'#2e1065'}));
 const ring=new THREE.Mesh(new THREE.TorusGeometry(r*.4,r*.07,16,64),new THREE.MeshBasicMaterial({color:'#ffffff',toneMapped:false}));
 const glow=new THREE.Mesh(new THREE.TorusGeometry(r*.4,r*.17,12,64),new THREE.MeshBasicMaterial({color:'#d8b4fe',transparent:true,opacity:.5,depthWrite:false,toneMapped:false}));
 ring.add(glow);ring.add(core);
 const halo=new THREE.Mesh(new THREE.SphereGeometry(r*1.35,24,16),new THREE.MeshBasicMaterial({color:'#a855f7',transparent:true,opacity:.1,side:THREE.BackSide,depthWrite:false,toneMapped:false}));
 // Slightly oversized, invisible target so the small marker is easy to click.
 const target=new THREE.Mesh(new THREE.SphereGeometry(r*1.3,12,8),new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false}));
 root.add(halo,cage,ring,target);
 root.traverse(node=>{node.userData.markerId=markerId;});
 root.userData.parts={cage,inner,ring,glow};
 return root;
}

export default function RoomViewer({url,name,markers,placementMode,onPlace,onSelectMarker,focus}:{url:string;name:string;markers:TwinMarker[];placementMode:boolean;onPlace:(point:Point)=>void;onSelectMarker:(marker:TwinMarker)=>void;focus?:Point}){
 const focusRef=useRef(focus);
 const host=useRef<HTMLDivElement>(null);const reset=useRef<()=>void>(()=>{});const modelRef=useRef<THREE.Object3D|null>(null);const markerRoot=useRef<THREE.Group|null>(null);const rebuildMarkers=useRef<(list:TwinMarker[])=>void>(()=>{});const markersRef=useRef(markers);const placementRef=useRef(placementMode);const onPlaceRef=useRef(onPlace);const onSelectRef=useRef(onSelectMarker);const [status,setStatus]=useState('Loading room model…');const [error,setError]=useState('');
 useEffect(()=>{markersRef.current=markers;rebuildMarkers.current(markers);},[markers]);
 useEffect(()=>{placementRef.current=placementMode;},[placementMode]);
 useEffect(()=>{onPlaceRef.current=onPlace;},[onPlace]);
 useEffect(()=>{onSelectRef.current=onSelectMarker;},[onSelectMarker]);
 useEffect(()=>{
  const container=host.current!;let disposed=false,frame=0;let renderer:THREE.WebGLRenderer;let model:THREE.Object3D|undefined;let markerSize=.04;const abort=new AbortController();setStatus('Loading room model…');setError('');
  const release=(object:THREE.Object3D)=>{const textures=new Set<THREE.Texture>();object.traverse(node=>{const mesh=node as THREE.Mesh;mesh.geometry?.dispose();const materials=Array.isArray(mesh.material)?mesh.material:mesh.material?[mesh.material]:[];for(const mat of materials){for(const value of Object.values(mat))if(value instanceof THREE.Texture)textures.add(value);mat.dispose();}});for(const texture of textures){texture.dispose();const img=texture.source?.data;if(typeof ImageBitmap!=='undefined'&&img instanceof ImageBitmap)img.close();}};
  const clearMarkers=()=>{if(markerRoot.current){markerRoot.current.parent?.remove(markerRoot.current);release(markerRoot.current);markerRoot.current=null;}};
  const drawMarkers=(value:unknown)=>{if(!model||disposed)return;const list=Array.isArray(value)?value as TwinMarker[]:[];clearMarkers();const group=new THREE.Group();group.name='energon-issue-markers';for(const marker of list){if(!marker||!Number.isFinite(marker.x)||!Number.isFinite(marker.y)||!Number.isFinite(marker.z))continue;const mesh=buildCrystalMarker(markerSize,marker.id);mesh.position.set(marker.x,marker.y,marker.z);group.add(mesh);}model.add(group);group.updateMatrixWorld(true);markerRoot.current=group;};
  rebuildMarkers.current=drawMarkers;
  try{renderer=new THREE.WebGLRenderer({antialias:true});}catch{setError('3D rendering is unavailable. Enable hardware acceleration or open this page in a WebGL-capable browser.');setStatus('');return;}
  renderer.setPixelRatio(Math.min(window.devicePixelRatio,2));renderer.setClearColor('#eef3ed');renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.domElement.setAttribute('aria-label',name+' interactive 3D model');renderer.domElement.setAttribute('role','img');container.appendChild(renderer.domElement);
  const scene=new THREE.Scene();scene.add(new THREE.HemisphereLight(0xffffff,0x7c8d78,3));const light=new THREE.DirectionalLight(0xffffff,3);light.position.set(5,10,7);scene.add(light);const fill=new THREE.DirectionalLight(0xffffff,2);fill.position.set(-5,3,-5);scene.add(fill);
  const camera=new THREE.PerspectiveCamera(45,1,.01,10000);const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;let radius=1;const center=new THREE.Vector3();
  function fit(){const distance=radius/Math.sin(THREE.MathUtils.degToRad(camera.fov/2))*1.3/Math.min(camera.aspect,1);camera.position.copy(center).add(new THREE.Vector3(1,.7,1).normalize().multiplyScalar(distance));camera.near=Math.max(radius/1000,.0001);camera.far=Math.max(distance*50,100);camera.updateProjectionMatrix();controls.target.copy(center);controls.minDistance=radius*.02;controls.maxDistance=distance*8;controls.update();}
  reset.current=fit;
  const resize=()=>{const width=Math.max(container.clientWidth,1),height=Math.max(container.clientHeight,1);renderer.setSize(width,height);camera.aspect=width/height;camera.updateProjectionMatrix();};const observer=new ResizeObserver(resize);observer.observe(container);resize();
  const pick=(event:MouseEvent)=>{if(event.button!==0||!model)return;const rect=renderer.domElement.getBoundingClientRect();if(!rect.width||!rect.height)return;const mouse=new THREE.Vector2((event.clientX-rect.left)/rect.width*2-1,-((event.clientY-rect.top)/rect.height)*2+1);const raycaster=new THREE.Raycaster();raycaster.setFromCamera(mouse,camera);const targets=model.children.filter(child=>child!==markerRoot.current);
   // While placing, a click always places. Otherwise a click selects a marker only if the room isn't in front of it.
   if(markerRoot.current&&!placementRef.current){const markerHit=raycaster.intersectObject(markerRoot.current,true)[0];const marker=markersRef.current.find(item=>item.id===markerHit?.object.userData.markerId);const wall=raycaster.intersectObjects(targets,true)[0];if(marker&&markerHit&&(!wall||markerHit.distance<=wall.distance+markerSize*2)){onSelectRef.current(marker);return;}}if(placementRef.current){const hit=raycaster.intersectObjects(targets,true)[0];if(hit){const point=model.worldToLocal(hit.point.clone());onPlaceRef.current({x:point.x,y:point.y,z:point.z});}}};
  renderer.domElement.addEventListener('click',pick);
  const lost=(event:Event)=>{event.preventDefault();setError('The 3D graphics context was interrupted. Select the room again to reload it.');};renderer.domElement.addEventListener('webglcontextlost',lost);
  const manager=new THREE.LoadingManager();manager.setURLModifier(resource=>{if(resource.startsWith('blob:'))return resource;throw new Error('This model references a separate resource. Upload a self-contained GLB.');});const loader=new GLTFLoader(manager);
  async function load(){try{const response=await fetch(url,{signal:abort.signal});if(!response.ok)throw new Error('The model could not be loaded. Sign in again or choose another room.');const bytes=await response.arrayBuffer();if(disposed)return;const gltf=await loader.parseAsync(bytes,'');if(disposed){release(gltf.scene);return;}model=gltf.scene;modelRef.current=model;const bounds=new THREE.Box3().setFromObject(model);if(bounds.isEmpty())throw new Error('The uploaded model contains no visible geometry.');bounds.getCenter(center);radius=Math.max(bounds.getSize(new THREE.Vector3()).length()/2,.01);if(!Number.isFinite(radius))throw new Error('The model contains invalid geometry.');markerSize=Math.max(radius*.035,.012);scene.add(model);fit();
   // Optionally open close to a point of interest (e.g. a complaint's marked spot). "Reset view" still frames the whole room.
   if(focusRef.current){const f=focusRef.current;const spot=model.localToWorld(new THREE.Vector3(f.x,f.y,f.z));const direction=camera.position.clone().sub(center).normalize();camera.position.copy(spot).add(direction.multiplyScalar(radius*.4));controls.target.copy(spot);controls.update();}drawMarkers(markersRef.current);setStatus('');}catch(e:any){if(!disposed){setError(e.message||'Unable to render this model.');setStatus('');}}}
  // Slow spin and a gentle pulse; the ring always faces the viewer. Motion is skipped for reduced-motion users.
  const still=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;let last=performance.now();
  const animateMarkers=(now:number)=>{const dt=Math.min((now-last)/1000,.1);last=now;for(const item of markerRoot.current?.children||[]){const parts=item.userData.parts;if(!parts)continue;if(!still){parts.cage.rotation.y+=dt*.35;parts.cage.rotation.x+=dt*.12;parts.inner.rotation.y-=dt*.7;parts.glow.material.opacity=.5+.2*Math.sin(now/420);}parts.ring.lookAt(camera.position);}};
  void load();const render=()=>{if(disposed)return;animateMarkers(performance.now());controls.update();renderer.render(scene,camera);frame=requestAnimationFrame(render);};render();
  return ()=>{disposed=true;abort.abort();cancelAnimationFrame(frame);observer.disconnect();controls.dispose();clearMarkers();if(model)release(model);modelRef.current=null;rebuildMarkers.current=()=>{};renderer.domElement.removeEventListener('click',pick);renderer.domElement.removeEventListener('webglcontextlost',lost);renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove();reset.current=()=>{};};
 },[url,name]);
 return <div><div className="twin-canvas-wrap"><div className="twin-canvas" ref={host}/>{(status||error)&&<div className="twin-overlay" role={error?'alert':'status'}><p className={error?'error':'info-note'}>{error||status}</p></div>}</div><div className="twin-controls"><p className="hint">Drag to rotate · Scroll or pinch to zoom · Right-drag or two-finger drag to pan</p><button className="secondary" onClick={()=>reset.current()} disabled={!!status||!!error}>Reset view</button></div></div>;
}
