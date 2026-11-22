/**
 * Verified technical specifications and functional mapping
 * for DAQ Board components.
 */
export const componentSpecs = {
  'LQFP-100_14x14mm_P0.5mm': {
    systemRole: 'Master Processor / MCU (STM32 Cortex-M4/M7)',
    architectureStage: 'Processor & Digital Core',
    description: 'Central Processing Unit responsible for orchestrating multi-channel synchronous ADC sampling, high-speed digital filtering, timestamping, and protocol packetization.',
    voltage: '3.3V DC',
    clock: 'Up to 168 MHz',
    features: ['100-pin LQFP', 'Hardware FPU', 'Direct DMA memory access', 'Multi-channel SPI/I2C/UART/Ethernet MAC']
  },
  'HX711--3DModel-STEP-56544': {
    systemRole: 'Precision 24-Bit ADC / Load Cell Amplifier',
    architectureStage: 'ADC / Digitization Engine',
    description: 'Precision 24-bit analog-to-digital converter designed for weigh scales and industrial control applications to interface directly with bridge sensors.',
    resolution: '24-Bit Delta-Sigma',
    gain: 'Selectable 32, 64, or 128',
    dataRate: '10SPS or 80SPS output data rate',
    features: ['Integrated low-noise PGA', 'Simultaneous 50/60Hz rejection', 'Differential sensor input']
  },
  'TLV9062IDR': {
    systemRole: 'Analog Front End (AFE) Precision Dual Op-Amp',
    architectureStage: 'Analog Front End (AFE)',
    description: 'Rail-to-rail input and output dual operational amplifier engineered for low-noise instrumentation signal conditioning prior to digitization.',
    bandwidth: '10 MHz Gain Bandwidth',
    slewRate: '6.5 V/µs',
    offset: '0.3 mV (typ) low offset voltage',
    features: ['RRIO (Rail-to-Rail Input/Output)', 'Low noise 10 nV/√Hz', 'Unity-gain stable']
  },
  'W5500--3DModel-STEP-56544': {
    systemRole: 'High-Speed Hardwired TCP/IP Ethernet Controller',
    architectureStage: 'Communication Interface',
    description: 'Hardwired TCP/IP embedded Ethernet controller that provides easier Internet connection to embedded systems with integrated PHY and MAC layers.',
    buffer: '32KB internal TX/RX memory buffers',
    interface: 'High-Speed SPI (up to 80 MHz)',
    speed: '10/100 Mbps Ethernet',
    features: ['8 independent hardware sockets', 'TCP, UDP, ICMP, IPv4, ARP, IGMP, PPPoE support', 'Auto-negotiation & Auto MDI/MDIX']
  },
  'LM76003RNPR': {
    systemRole: 'Synchronous Step-Down DC-DC Voltage Regulator',
    architectureStage: 'Power Delivery Network (PDN)',
    description: 'Industrial 3.5V to 60V, 3.5A synchronous step-down voltage regulator providing efficient, ultra-clean power to analog and digital rails.',
    inputRange: '3.5V to 60V DC',
    outputCurrent: 'Up to 3.5A continuous',
    efficiency: 'Up to 95%',
    features: ['Low EMI spread spectrum', 'Adjustable switching frequency', 'Overcurrent & thermal protection']
  },
  'AP2114H-3.3TRG1': {
    systemRole: 'Ultra-Low Noise 3.3V LDO Voltage Regulator',
    architectureStage: 'Power Delivery Network (PDN)',
    description: 'High-accuracy, low-dropout linear regulator providing clean 3.3V supply with high PSRR for noise-sensitive analog instrumentation circuitry.',
    dropout: '250 mV @ 1A load',
    accuracy: '±1.5% output tolerance',
    current: '1.0A continuous output',
    features: ['Thermal shutdown', 'Current limit protection', 'High PSRR']
  },
  'Crystal_SMD_3225-4Pin_3.2x2.5mm': {
    systemRole: 'Precision Master Reference Oscillator',
    architectureStage: 'Clock & Synchronization',
    description: 'High-stability miniature SMD crystal resonator generating clean reference clocks for MCU timing and Ethernet PHY synchronization.',
    frequency: '25.000 MHz / 8.000 MHz',
    tolerance: '±10 ppm frequency stability',
    package: '3.2 × 2.5 mm 4-pad hermetic seam seal',
    features: ['Low aging rate', 'Ultra-low phase jitter']
  },
  'HR911105A--3DModel-STEP-56544': {
    systemRole: 'Industrial RJ45 Modular Jack with Integrated Magnetics',
    architectureStage: 'Communication Interface',
    description: 'Single-port RJ45 Ethernet connector with internal 1:1 isolation transformers, common-mode chokes, and status LEDs for galvanic isolation.',
    isolation: '1500 Vrms dielectric isolation',
    standard: 'IEEE 802.3 10/100Base-T compliant',
    shielding: 'Brass shell with nickel plating and integrated grounding tabs'
  },
  'XT60PW-F--3DModel-STEP-510211': {
    systemRole: 'High-Current DC Power Input Connector (Right-Angle)',
    architectureStage: 'Power Delivery Network (PDN)',
    description: 'Heavy-duty polarized DC power connector rated for continuous high current with gold-plated spring pins for low contact resistance.',
    rating: '30A continuous / 60A instantaneous pulse',
    contactResistance: '< 0.50 mΩ',
    features: ['Reverse-polarity keyed nylon housing', 'UL94 V-0 flame retardant']
  },
  'USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal': {
    systemRole: 'High-Speed USB-C Interface & Configuration Port',
    architectureStage: 'Communication Interface',
    description: '16-pin mid-mount USB Type-C receptacle facilitating board configuration, firmware upgrades, and telemetry streaming.',
    rating: '5A / 20V (100W USB-PD capable)',
    durability: '10,000 mating cycles',
    features: ['Dual-row surface mount with robust through-hole shield stakes']
  },
  'S4B-PH-SM4-TB--3DModel-STEP-56544': {
    systemRole: 'Industrial Strain Gauge / Sensor Input Header (4-Pin)',
    architectureStage: 'Analog Sensor Interface',
    description: 'JST PH series 2.0mm pitch right-angle shrouded header connecting external Wheatstone bridge load cells and analog transducers.',
    pitch: '2.00 mm',
    current: '2.0A AC/DC',
    features: ['Positive friction lock', 'Gold-plated phosphor bronze contacts']
  },
  'SRR1280A': {
    systemRole: 'Shielded Power Inductor',
    architectureStage: 'Power Delivery Network (PDN)',
    description: 'High-reliability shielded power inductor for the switching regulator, preventing electromagnetic interference from coupling into delicate analog signals.',
    package: '12.5 × 12.5 × 8.0 mm',
    features: ['Magnetic shielding', 'Low DCR', 'High saturation current']
  },
  'IRF4905STRLPBF': {
    systemRole: 'High-Power P-Channel HEXFET Power MOSFET',
    architectureStage: 'Power Protection & Switching',
    description: 'Ultra-low on-resistance power MOSFET utilized for reverse-voltage protection and solid-state power gating.',
    vds: '-55V',
    rds_on: '0.02 Ω',
    features: ['Advanced HEXFET technology', 'Fast switching capability']
  },
  'SOIC-8_3.9x4.9mm_P1.27mm': {
    systemRole: 'Non-Volatile Calibration EEPROM / High-Speed SRAM',
    architectureStage: 'Memory & Storage Subsystem',
    description: 'High-endurance serial memory dedicated to storing factory calibration matrices, zero-offsets, polynomial correction curves, and system event logs.',
    interface: 'SPI / I2C Serial Bus',
    endurance: '1,000,000 write cycles',
    dataRetention: '> 100 years',
    features: ['Hardware write-protect pin', 'Ultra-low standby current']
  }
};
