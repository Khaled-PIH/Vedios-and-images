// Prompt presets that push the AI models toward "real camera" footage and photo styles.

export const IMAGE_STYLES = {
  none: { label: 'No style (prompt as written)', text: '' },
  photoreal: {
    label: 'Photoreal (shot on camera)',
    text: 'Ultra-realistic photograph, shot on a full-frame mirrorless camera, 35mm lens at f/1.8, natural light, true-to-life skin texture and materials, subtle film grain, accurate shadows, no CGI look, no illustration.',
  },
  phone: {
    label: 'Phone snapshot',
    text: 'Casual smartphone photo, slightly imperfect framing, natural mixed lighting, realistic HDR processing, authentic everyday moment, looks like a real unedited phone picture.',
  },
  portrait: {
    label: 'Studio portrait',
    text: 'Professional studio portrait, 85mm lens, soft key light with rim light, creamy bokeh background, sharp eyes, realistic skin pores, magazine quality.',
  },
  product: {
    label: 'Product / e-commerce',
    text: 'Commercial product photography, clean seamless background, softbox lighting, crisp reflections, high detail, catalogue-ready.',
  },
  cinematic: {
    label: 'Cinematic still',
    text: 'Cinematic film still, anamorphic lens, shallow depth of field, moody color grade with teal shadows and warm highlights, 2.39:1 composition feel, atmospheric haze.',
  },
  anime: { label: 'Anime', text: 'High quality anime illustration, clean line art, vibrant cel shading, detailed background.' },
  pixar: { label: '3D animated', text: 'Stylized 3D animated movie render, soft global illumination, expressive characters, rich colors.' },
  watercolor: { label: 'Watercolor', text: 'Delicate watercolor painting, paper texture, soft bleeding pigments.' },
  poster: { label: 'Ad / poster design', text: 'Bold advertising poster design, strong typography area, striking composition, high contrast, social-media ready.' },
};

export const CAMERA_PRESETS = {
  none: { label: 'No camera style', text: '' },
  handheld: {
    label: 'Handheld phone (live)',
    text: 'Filmed handheld on a smartphone, natural micro camera shake, autofocus breathing, realistic exposure shifts, vertical social video feel, real-life footage, not CGI.',
  },
  vlog: {
    label: 'Vlog / selfie',
    text: 'Selfie vlog footage, front camera held at arm length, person talking to the camera, natural room ambience, authentic creator video.',
  },
  news: {
    label: 'Live news broadcast',
    text: 'Live TV news camera footage, shoulder-mounted broadcast camera, slight sway, realistic outdoor lighting, documentary realism.',
  },
  cinematic: {
    label: 'Cinematic dolly',
    text: 'Cinematic shot on an ARRI cinema camera, slow smooth dolly movement, shallow depth of field, anamorphic flares, film grain, professional color grade.',
  },
  drone: {
    label: 'Drone aerial',
    text: 'Aerial drone footage, smooth forward glide and gentle rise, wide lens, golden hour light, realistic landscape detail.',
  },
  gopro: {
    label: 'Action cam (POV)',
    text: 'First-person POV action camera footage, ultra wide fisheye lens, energetic motion, realistic motion blur.',
  },
  cctv: {
    label: 'Security camera',
    text: 'Static CCTV security camera footage, high angle, wide lens, slightly washed colors, timestamp-style realism.',
  },
  tripod: {
    label: 'Locked-off tripod',
    text: 'Static tripod shot, perfectly stable frame, natural subject motion only, realistic lighting.',
  },
  animation: {
    label: '3D animation',
    text: 'Stylized 3D animated film, smooth character animation, expressive motion, rich lighting.',
  },
};

export function withStyle(prompt, preset, table) {
  const extra = table[preset]?.text;
  return extra ? `${prompt.trim()}\n\nStyle: ${extra}` : prompt.trim();
}
