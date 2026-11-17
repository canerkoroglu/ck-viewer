export const search = {
  allPhotos: 'All Photos',
  quoted: '“{text}”',
  header: {
    semantic: 'Semantic search',
    matches: '· {count} matches',
    relevance: 'Relevance',
    relevanceHint: 'Hide results below this image–text similarity. Lower shows more, looser matches.',
    partial: 'Indexed {indexed} of {total} photos — results grow as indexing continues',
    similarTo: 'Similar to {count} photos',
    similarPhotos: 'Similar photos',
    photos: '· {count} photos',
    rankedEmbedding: 'Ranked by SigLIP 2 image embeddings (content and composition)',
    rankedVisual: 'Ranked by perceptual hash and colour (turn on semantic search for content-aware results)',
    aiSimilarity: 'AI similarity',
    visualSimilarity: 'Visual similarity',
    similarity: 'Similarity',
    similarityHint: 'Hide photos less similar than this.'
  },
  settings: {
    title: 'Semantic search',
    intro:
      'Describe what you are looking for (“kids at the beach”, “red car at night”, “Hund im Schnee”) and Find Similar by content. Runs entirely on this Mac with <link>{model}</link> ({license}); nothing is uploaded.',
    enable: 'Enable semantic search',
    installedDesc: 'Model installed.',
    downloadDesc: 'Downloads the model once ({size}, {license}) through the network gateway, then indexes your photos in the background.',
    offline: 'Offline mode is on — turn it off in Privacy to download.',
    installed: 'Installed',
    downloading: 'Downloading model… {percent}%',
    notDownloaded: 'The model is not downloaded yet.',
    downloadNow: 'Download now',
    indexing: 'Indexing: {indexed} of {total} photos',
    indexed: '{indexed} photos indexed',
    defaultRelevance: 'Default relevance',
    defaultRelevanceDesc: 'Results below this image–text similarity are hidden. Adjust per search with the slider above the results.'
  },
  similarPhotos: 'Similar Photos',
  similarTo: 'Similar to {count} Photos',
  findSimilar: 'Find Similar',
  findSimilarShortcut: 'Find Similar (S)',
  findSimilarTo: 'Find Similar to {count} Photos',
  findSimilarSelection: 'Find Similar to Selection',
  aiAvailable: 'AI similarity available',
  suggest: {
    semantic: 'Search semantically for “{text}”',
    meaning: 'Search by meaning for “{text}”',
    indexed: '{percent}% indexed',
    ai: 'AI',
    downloading: 'Model downloading…',
    turnOn: 'Turn on in Settings'
  }
} as const
