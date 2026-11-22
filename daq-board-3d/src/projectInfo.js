/**
 * Technical narrative and engineering data for the DAQ Board system.
 */
export const PROJECT = {
  title: 'DAQ-Pro 24-Bit Precision Multi-Channel Data Acquisition System',
  subtitle: 'Industrial Instrumentation Architecture & High-Resolution Telemetry Engine',
  version: 'Hardware Revision 1.4 · Industrial Grade',
  overview:
    'Engineered for mission-critical aerospace, rocketry, structural health monitoring, and precision load-cell instrumentation. Combines 24-bit delta-sigma digitization with synchronized analog front-ends, hardware TCP/IP offloading, and deterministic signal conditioning in a compact form factor.',

  specs: [
    { label: 'Digitization Resolution', value: '24-Bit Synchronous Delta-Sigma' },
    { label: 'Front-End Bandwidth', value: '10 MHz Rail-to-Rail Low-Noise (TLV9062)' },
    { label: 'Sampling / Data Rate', value: 'Configurable 10 / 80 SPS per Channel' },
    { label: 'Host Interfaces', value: '10/100 Mbps Hardwired TCP/IP Ethernet & High-Speed USB-C' },
    { label: 'Power Supply Range', value: 'DC 7.0V – 48.0V (Wide Input Buck + Dual Low-Noise LDOs)' },
    { label: 'PCB Substrate', value: '4-Layer TG170 FR4 · 1oz Inner / 2oz Outer Copper · ENIG Finish' }
  ],

  scenes: [
    {
      id: 1,
      title: 'Scene 1: Hero Introduction',
      duration: '4.0s',
      subtitle: 'Fully Assembled Product in Studio Lighting',
      desc: 'Floating in a high-contrast dark studio environment. Large soft key light with strong rim reflections accentuate the precision CNC anodized enclosure and glass-finish FR4 substrate.'
    },
    {
      id: 2,
      title: 'Scene 2: Controlled Exploded View',
      duration: '6.5s',
      subtitle: 'Logical Staggered Separation',
      desc: 'Engineered expansion hierarchy: Top enclosure and tinted optics lift first (100mm), followed by front I/O bezel (75mm), board-level interfaces, internal structural standoffs, main PCB layer, IC packages, and bottom baseplate.'
    },
    {
      id: 3,
      title: 'Scene 3: PCB Reveal & Micro-Lifting',
      duration: '4.5s',
      subtitle: 'The Circuit Board as Hero',
      desc: 'Camera pushes into the PCB surface. Key active silicon components (MCU, 24-bit ADCs, Low-Noise AFE Op-Amps, Ethernet MAC/PHY, Power Regulators) rise gently 3mm to 10mm above solder pads with smooth ease-out curves.'
    },
    {
      id: 4,
      title: 'Scene 4: Architecture Visualization',
      duration: '5.5s',
      subtitle: 'Synchronous Signal Pipeline',
      desc: 'Luminescent energy flows track the physical telemetry path: Sensor Input Headers → Low-Noise Analog Front End (AFE) → 24-bit Delta-Sigma ADC → 168MHz ARM Cortex Processor Core → Non-Volatile Memory Buffer → Ethernet TCP/IP Network Interface.'
    },
    {
      id: 5,
      title: 'Scene 5: Micro Detail Shots',
      duration: '5.0s',
      subtitle: 'Extreme Close-Up Engineering Scale',
      desc: 'Cinematic shallow depth-of-field glide across high-density 0.5mm pitch MCU pins, shielded 12.5mm power inductor, precision 25MHz reference oscillator, and gold-plated JST interface headers.'
    },
    {
      id: 6,
      title: 'Scene 6: Full Exploded Beauty Shot',
      duration: '4.0s',
      subtitle: 'Suspended Layered Balance',
      desc: 'All structural and silicon strata suspended in perfect alignment without geometric overlap: Top Cover, Thermal Spacer Layer, Active Silicon, High-TG PCB Substrate, and Anodized Baseplate.'
    },
    {
      id: 7,
      title: 'Scene 7: Controlled Reassembly',
      duration: '4.5s',
      subtitle: 'Reverse Harmonic Mechanical Convergence',
      desc: 'Smooth deceleration curves guide every silicon component, connector, and mechanical shield back into their exact mechanical detents with zero snapping or abrupt stops.'
    },
    {
      id: 8,
      title: 'Scene 8: Final Hero Shot',
      duration: '3.5s',
      subtitle: 'Confident Studio Showcase',
      desc: 'The fully unified instrument performs a slow cinematic 360° turn with edge ray-traced highlights and soft filmic bloom, leaving a striking impression of industrial elegance.'
    }
  ]
};
