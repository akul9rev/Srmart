export const CATEGORIES = [
  'All',
  'Flat Deals',
  'Lab & Uniforms',
  'Projects',
  'Calculators',
  'Bike & Scooty',
  'Furniture',
  'Hostel Essentials',
  'Flat Essentials',
  'Books',
  'Electronics',
  'Other'
];

export const INITIAL_PRODUCTS = [
  {
    id: 'calculator-001',
    slug: 'casio-fx-991es-plus',
    title: 'Casio FX-991ES Plus Scientific Calculator',
    price: 650,
    category: 'Calculators',
    condition: 'Good',
    description: 'Used it for two semesters of Engineering Math and Digital Electronics. Battery holds full charge, solar cell works fine, zero cracks on screen.',
    images: [
      'https://images.unsplash.com/photo-1594980596870-8aa52a78d8cd?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1611125832047-1d7ad1e8e48a?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Rahul Sharma',
      year: '2nd Year',
      department: 'Mechanical Engineering'
    },
    pickupLocation: 'Tech Park / Java Canteen',
    negotiable: true,
    listedDate: '15 Sep 2026',
    status: 'available',
    brand: 'Casio',
    usageDuration: '2 Semesters',
    accessories: 'Hard protective slide cover included'
  },
  {
    id: 'labcoat-002',
    slug: 'engineering-lab-coat',
    title: 'Official Engineering Lab Coat (White Cotton, Size L)',
    price: 250,
    category: 'Lab & Uniforms',
    condition: 'Excellent',
    description: 'Washed and ironed white cotton lab coat with front pocket. Mandatory for Chemistry, Workshop, and Biotech labs.',
    images: [
      'https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1576091160399-112ba8d25d1d?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Arjun Mehta',
      year: '3rd Year',
      department: 'Biotechnology'
    },
    pickupLocation: 'Bio Tech Park Block',
    negotiable: false,
    listedDate: '15 Sep 2026',
    status: 'available',
    size: 'L',
    department: 'Biotechnology',
    usageDuration: '1 Semester'
  },
  {
    id: 'book-003',
    slug: 'higher-engineering-mathematics-grewal',
    title: 'Higher Engineering Mathematics - B.S. Grewal (44th Ed)',
    price: 300,
    category: 'Books',
    condition: 'Good',
    description: 'Standard textbook for 1st & 2nd year math courses. No torn pages, written handwritten formula summary sheets attached inside back cover.',
    images: [
      'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1512820790803-83ca734da794?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Priya Nair',
      year: '2nd Year',
      department: 'Computer Science'
    },
    pickupLocation: 'UB Building 4th Floor',
    negotiable: true,
    listedDate: '14 Sep 2026',
    status: 'available'
  },
  {
    id: 'table-004',
    slug: 'foldable-study-table',
    title: 'Sturdy Foldable Hostel Study Table & Desk',
    price: 1200,
    category: 'Furniture',
    condition: 'Good',
    description: 'Used it in my hostel room for about a year. Folds flat in 5 seconds to tuck under the bed. No major damage, selling because I am moving out.',
    images: [
      'https://images.unsplash.com/photo-1518455027359-f3f8164ba6bd?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1538688525198-9b88f6f53126?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Rohit Verma',
      year: '4th Year',
      department: 'Civil Engineering'
    },
    pickupLocation: 'Paari Hostel Block',
    negotiable: true,
    listedDate: '13 Sep 2026',
    status: 'available',
    material: 'Engineered Wood & Steel',
    dimensions: '3ft x 2ft',
    age: '1 Year'
  },
  {
    id: 'bike-005',
    slug: 'hero-sprint-21-speed-cycle',
    title: 'Hero Sprint 21-Speed Mountain Gear Bicycle',
    price: 4200,
    category: 'Bike & Scooty',
    condition: 'Good',
    description: 'Great for getting between Tech Park, Java Canteen, and Arch Gate quickly. Dual disc brakes and gears shifted smoothly.',
    images: [
      'https://images.unsplash.com/photo-1485965120184-e220f721d03e?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1532298229144-0ec0c57515c7?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Karthik Raja',
      year: '3rd Year',
      department: 'Mechanical Engineering'
    },
    pickupLocation: 'Main Gate / Arch Area',
    negotiable: true,
    listedDate: '15 Sep 2026',
    status: 'available',
    brand: 'Hero',
    model: 'Sprint Pro',
    gearCount: '21 Speed',
    age: '1.5 Years'
  },
  {
    id: 'headphones-006',
    slug: 'sony-wh-ch720n-headphones',
    title: 'Sony WH-CH720N Wireless ANC Headphones',
    price: 3200,
    category: 'Electronics',
    condition: 'Like New',
    description: 'Used mostly for library study sessions. Active noise cancelling works great, battery lasts over 30 hours.',
    images: [
      'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1484704849700-f032a568e944?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Devansh Patel',
      year: '4th Year',
      department: 'Information Technology'
    },
    pickupLocation: 'Java Canteen',
    negotiable: false,
    listedDate: '15 Sep 2026',
    status: 'available',
    brand: 'Sony',
    usageDuration: '6 Months',
    accessories: 'Original Type-C charging cable'
  },
  {
    id: 'keyboard-007',
    slug: 'keychron-k2-mechanical-keyboard',
    title: 'Keychron K2 Wireless Mechanical Keyboard (Gateron Red)',
    price: 2400,
    category: 'Electronics',
    condition: 'Like New',
    description: '75% layout mechanical keyboard with quiet Red switches. Bluetooth and wired mode both work fine for coding.',
    images: [
      'https://images.unsplash.com/photo-1587829741301-dc798b83add3?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1618384887929-16ec33fab9ef?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Siddharth Rao',
      year: '3rd Year',
      department: 'Software Engineering'
    },
    pickupLocation: 'Tech Park Food Court',
    negotiable: true,
    listedDate: '15 Sep 2026',
    status: 'available',
    brand: 'Keychron',
    usageDuration: '4 Months',
    accessories: 'Keycap puller & Type-C cable'
  },
  {
    id: 'kettle-008',
    slug: 'mini-electric-hostel-kettle',
    title: 'Stainless Steel Mini Hostel Electric Kettle (1.2L)',
    price: 450,
    category: 'Hostel Essentials',
    condition: 'Good',
    description: 'Lifesaver in hostel for late night Maggi and tea during exams. Heats water in 2 minutes.',
    images: [
      'https://images.unsplash.com/photo-1594212699903-ec8a3eca50f6?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1522337360788-8b13dee7a37e?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Vibhuti Gupta',
      year: '3rd Year',
      department: 'Chemical Engineering'
    },
    pickupLocation: 'MRA Hostel Block',
    negotiable: false,
    listedDate: '15 Sep 2026',
    status: 'available',
    brand: 'Pigeon',
    usageDuration: '1 Year',
    accessories: 'Power cord'
  },
  {
    id: 'backpack-009',
    slug: 'north-face-30l-college-backpack',
    title: 'The North Face 30L Waterproof Laptop Backpack',
    price: 1100,
    category: 'Hostel Essentials',
    condition: 'Good',
    description: 'Sturdy bag with padded 15-inch laptop section. Fits heavy engineering books easily and waterproof for monsoon.',
    images: [
      'https://images.unsplash.com/photo-1553062407-98eeb64c6a62?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1622560480605-d83c853bc5c3?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Akash Deep',
      year: '2nd Year',
      department: 'ECE'
    },
    pickupLocation: 'Clock Tower Canteen',
    negotiable: true,
    listedDate: '14 Sep 2026',
    status: 'available',
    brand: 'The North Face',
    usageDuration: '1 Year',
    accessories: 'Rain cover'
  },
  {
    id: 'camera-010',
    slug: 'nikon-d3500-dslr-camera',
    title: 'Nikon D3500 DSLR Camera + 18-55mm VR Lens Kit',
    price: 16500,
    category: 'Electronics',
    condition: 'Like New',
    description: 'Used for fest photography and media club assignments. Low shutter count, comes with bag and charger.',
    images: [
      'https://images.unsplash.com/photo-1516035069371-29a1b244cc32?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1502920917128-1aa500764cbd?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Arjun Menon',
      year: '4th Year',
      department: 'Visual Communication'
    },
    pickupLocation: 'Tech Park / UB',
    negotiable: true,
    listedDate: '15 Sep 2026',
    status: 'available',
    brand: 'Nikon',
    usageDuration: '8 Months',
    accessories: '64GB SD card & charger'
  },
  {
    id: 'dsa-book-011',
    slug: 'data-structures-algorithms-java-book',
    title: 'Data Structures & Algorithms in Java (Lafore 2nd Ed)',
    price: 390,
    category: 'Books',
    condition: 'Good',
    description: 'Used during placement prep and coding rounds. Clean pages with important interview questions marked.',
    images: [
      'https://images.unsplash.com/photo-1532012197267-da84d127e765?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Meera Krishnan',
      year: '3rd Year',
      department: 'Computer Science'
    },
    pickupLocation: 'Central Library Lawn',
    negotiable: false,
    listedDate: '15 Sep 2026',
    status: 'available'
  },
  {
    id: 'sports-012',
    slug: 'yonex-arcsaber-11-badminton-set',
    title: 'Yonex Arcsaber 11 Play Badminton Racket Set',
    price: 1800,
    category: 'Hostel Essentials',
    condition: 'Like New',
    description: 'Strung at 25 lbs. Used at campus indoor court for 2 months. No cracks on frame.',
    images: [
      'https://images.unsplash.com/photo-1626225980141-182839857711?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Tanmay Saxena',
      year: '2nd Year',
      department: 'Aerospace Engineering'
    },
    pickupLocation: 'SRM Indoor Sports Complex',
    negotiable: true,
    listedDate: '15 Sep 2026',
    status: 'available',
    brand: 'Yonex',
    usageDuration: '2 Months',
    accessories: 'Full cover bag'
  },
  {
    id: 'lamp-013',
    slug: 'wipro-led-smart-desk-lamp',
    title: 'Wipro LED Smart Touch Dimmable Desk Lamp',
    price: 550,
    category: 'Hostel Essentials',
    condition: 'Like New',
    description: '3 light modes with brightness touch controls. Goose-neck bends easily for late night studying.',
    images: [
      'https://images.unsplash.com/photo-1534073828943-f801091bb18c?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Priyan Nair',
      year: '1st Year',
      department: 'EEE'
    },
    pickupLocation: 'Adhiyaman Hostel Block',
    negotiable: false,
    listedDate: '15 Sep 2026',
    status: 'available',
    brand: 'Wipro',
    usageDuration: '3 Months',
    accessories: 'USB cable'
  },
  {
    id: 'drafter-014',
    slug: 'engineering-graphics-mini-drafter-set',
    title: 'Engineering Graphics A2 Mini Drafter & Board Kit',
    price: 600,
    category: 'Lab & Uniforms',
    condition: 'Like New',
    description: 'Used for 1st year Engineering Graphics drawings. Omega mini drafter with clamp, set squares, and A2 bag.',
    images: [
      'https://images.unsplash.com/photo-1581092335397-9583fe92d232?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Nikhil R',
      year: '1st Year',
      department: 'Automobile Engineering'
    },
    pickupLocation: 'Mechanical Block Ground Floor',
    negotiable: true,
    listedDate: '15 Sep 2026',
    status: 'available',
    size: 'A2 Standard',
    department: 'Engineering Graphics',
    usageDuration: '1 Semester'
  },
  {
    id: 'flat-015',
    slug: 'prestige-induction-cooktop-pan-set',
    title: 'Prestige 2000W Induction Cooktop & Pan Set',
    price: 1450,
    category: 'Flat Essentials',
    condition: 'Like New',
    description: 'Bought for flat cooking in Potheri. Fast heating, works great for Maggi, tea, and everyday cooking.',
    images: [
      'https://images.unsplash.com/photo-1556911220-e15b29be8c8f?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1584269600464-37b1b58a9fe7?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Rohan Joshi',
      year: '4th Year',
      department: 'CSE'
    },
    pickupLocation: 'Estancia Apartments / Potheri',
    negotiable: true,
    listedDate: '15 Sep 2026',
    status: 'available',
    brand: 'Prestige',
    usageDuration: '6 Months',
    accessories: 'Induction pan'
  },
  {
    id: 'mechdress-016',
    slug: 'mechanical-workshop-boilersuit-dress',
    title: 'Official Mechanical Workshop Boiler Suit (Navy, Size L)',
    price: 350,
    category: 'Lab & Uniforms',
    condition: 'Excellent',
    description: 'Mandatory navy blue cotton boilersuit for Mechanical and Workshop lab sessions. Clean condition.',
    images: [
      'https://images.unsplash.com/photo-1504328345606-18bbc8c9d7d1?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Aditya Kumar',
      year: '3rd Year',
      department: 'Mechanical Engineering'
    },
    pickupLocation: 'Tech Park Mech Lab',
    negotiable: false,
    listedDate: '15 Sep 2026',
    status: 'available',
    size: 'L',
    department: 'Mechanical Engineering',
    usageDuration: '1 Semester'
  },
  {
    id: 'chair-017',
    slug: 'ergonomic-mesh-hostel-study-chair',
    title: 'Ergonomic Mesh Study Chair with Lumbar Support',
    price: 950,
    category: 'Furniture',
    condition: 'Like New',
    description: 'Comfortable desk chair with height adjust. Perfect for long study hours in hostel room. Moving out so selling.',
    images: [
      'https://images.unsplash.com/photo-1580481072645-022f9a6d1270?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Siddharth V',
      year: '4th Year',
      department: 'CSE'
    },
    pickupLocation: 'Nelson Mandela Hostel',
    negotiable: true,
    listedDate: '15 Sep 2026',
    status: 'available',
    material: 'Breathable Mesh & Steel',
    dimensions: 'Standard Desk Height',
    age: '8 Months'
  },
  {
    id: 'cooler-018',
    slug: 'symphony-12l-personal-hostel-air-cooler',
    title: 'Symphony Personal Room Air Cooler 12L for Hostel',
    price: 1850,
    category: 'Hostel Essentials',
    condition: 'Good',
    description: 'Compact room cooler with honeycomb cooling pads. Kept room cool during summer months.',
    images: [
      'https://images.unsplash.com/photo-1626806787461-102c1bfaaea1?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Aman Deep',
      year: '3rd Year',
      department: 'ECE'
    },
    pickupLocation: 'Sannasi Hostel Block',
    negotiable: true,
    listedDate: '15 Sep 2026',
    status: 'available',
    brand: 'Symphony',
    usageDuration: '1 Season',
    accessories: 'Power cord'
  },
  {
    id: 'scooty-019',
    slug: 'tvs-jupiter-110cc-campus-scooty',
    title: 'TVS Jupiter 110cc Campus Scooty (SRM Pass / Low KM)',
    price: 32000,
    category: 'Bike & Scooty',
    condition: 'Good',
    description: 'Maintained scooty with valid SRM campus sticker. Engine runs smoothly, reliable for Potheri commute.',
    images: [
      'https://images.unsplash.com/photo-1558981806-ec527fa84c39?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Varun Sharma',
      year: '4th Year',
      department: 'Civil Engineering'
    },
    pickupLocation: 'Arch Gate',
    negotiable: true,
    listedDate: '15 Sep 2026',
    status: 'available',
    brand: 'TVS',
    model: 'Jupiter 110',
    gearCount: '110cc',
    age: '2 Years'
  },
  {
    id: 'mattress-020',
    slug: 'high-density-single-bed-hostel-mattress',
    title: 'High-Density Single Bed Hostel Foam Mattress (3x6 ft)',
    price: 750,
    category: 'Hostel Essentials',
    condition: 'Like New',
    description: 'Clean single bed foam mattress. Fits standard hostel iron cot perfectly. Used for one semester.',
    images: [
      'https://images.unsplash.com/photo-1631049307264-da0ec9d70304?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Kavya S',
      year: '2nd Year',
      department: 'Biotechnology'
    },
    pickupLocation: 'Kalpana Chawla Girls Hostel',
    negotiable: false,
    listedDate: '15 Sep 2026',
    status: 'available',
    brand: 'Sleepwell',
    usageDuration: '6 Months',
    accessories: 'Cotton cover'
  },
  {
    id: 'project-iot-021',
    slug: 'esp32-smart-energy-meter-project-kit',
    title: 'ESP32 Smart Energy Monitor - Final Year Project Hardware & Code',
    price: 2200,
    category: 'Projects',
    condition: 'Like New',
    description: 'Built for 4th year EEE project. Includes working ESP32 hardware circuit, LCD display, CT current sensor, C++ code, schematic, and report copy.',
    images: [
      'https://images.unsplash.com/photo-1518770660439-4636190af475?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Deepak V',
      year: '4th Year',
      department: 'Electrical & Electronics'
    },
    pickupLocation: 'Tech Park Electrical Lab',
    negotiable: true,
    listedDate: '15 Sep 2026',
    status: 'available',
    projectCourse: 'Smart Sensor Project',
    components: 'ESP32 Board, Current Sensor, LCD, Relay',
    projectStatus: 'Tested & Working'
  },
  {
    id: 'project-arduino-022',
    slug: 'arduino-water-level-controller-mini-project',
    title: 'Arduino Automatic Water Level Controller (Mini Project Kit)',
    price: 950,
    category: 'Projects',
    condition: 'Like New',
    description: 'Used for 3rd year ECE mini project lab. Includes Arduino UNO, ultrasonic sensor, 5V relay, mini water pump, breadboard, and working sketch.',
    images: [
      'https://images.unsplash.com/photo-1555680202-c86f0e12f086?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Sneha Roy',
      year: '3rd Year',
      department: 'ECE'
    },
    pickupLocation: 'Tech Park ECE Block',
    negotiable: true,
    listedDate: '15 Sep 2026',
    status: 'available',
    projectCourse: 'Embedded Systems & Automation Project',
    components: 'Arduino UNO, HC-SR04, Relay, Pump',
    projectStatus: 'Working + Code & Report'
  },
  {
    id: 'flat-abode-001',
    slug: '2bhk-flat-deal-abode-valley',
    title: 'Spacious 2 BHK Flat (Private Room for Student)',
    price: 11000,
    category: 'Flat Deals',
    condition: 'Furnished',
    description: 'Fully furnished 2 BHK in Abode Valley with AC, high-speed WiFi, geyser, washing machine, and modular kitchen. Looking for 1 flatmate to occupy the master bedroom. Zero brokerage, direct student deal.',
    images: [
      'https://images.unsplash.com/photo-1522708323590-d24dbb6b0267?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1502672260266-1c1ef2d93688?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1560448204-e02f11c3d0e2?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Rohan Gupta',
      year: '3rd Year',
      department: 'Computer Science'
    },
    pickupLocation: 'Abode Valley',
    negotiable: false,
    listedDate: '24 Sep 2026',
    status: 'available',
    brokerage: 0,
    securityDeposit: 22000,
    peopleCount: '2.5 BHK (5 Members)'
  },
  {
    id: 'flat-estancia-002',
    slug: '3bhk-flat-deal-estancia',
    title: 'Luxury 3 BHK Flatshare in Estancia Tower 4',
    price: 9500,
    category: 'Flat Deals',
    condition: 'Ultra-Furnished',
    description: 'Ultra-furnished 3 BHK flat inside Estancia Apartments. Room comes with attached washroom, balcony view, double bed, study desk, AC, and refrigerator in kitchen. Looking for 2 people / sharing.',
    images: [
      'https://images.unsplash.com/photo-1560185007-cde436f6a4d0?auto=format&fit=crop&w=800&q=80',
      'https://images.unsplash.com/photo-1512917774080-9991f1c4c750?auto=format&fit=crop&w=800&q=80'
    ],
    seller: {
      name: 'Aditya Sen',
      year: '4th Year',
      department: 'Mechanical Engineering'
    },
    pickupLocation: 'Estancia',
    negotiable: true,
    listedDate: '24 Sep 2026',
    status: 'available',
    brokerage: 0,
    securityDeposit: 20000,
    peopleCount: '3 BHK (6 Members)'
  }
];
