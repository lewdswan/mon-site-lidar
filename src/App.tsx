import { setWorkerUrl } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'

setWorkerUrl(workerUrl)

import './App.css'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react'
import Map, {
  Layer,
  NavigationControl,
  type MapRef,
} from '@vis.gl/react-maplibre'
import type { Map as MapLibreMap } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'

type GpsPoint = {
  position: [number, number]
  elevation: number | null
  time: number | null
}

type GpsStats = {
  distanceKm: number
  elevationGain: number | null
  durationSeconds: number | null
  maxSpeedKmh: number | null
}

type GpsTrack = {
  id: string
  name: string
  color: string
  visible: boolean
  points: GpsPoint[]
  stats: GpsStats
}

type ProjectSettings = {
  theme?: string
  showMNT?: boolean
  showMNS?: boolean
  showMNH?: boolean
  lidarOpacity?: number
  show3D?: boolean
  reliefExaggeration?: number
}

type PlaceSuggestion = {
  label: string
  longitude: number
  latitude: number
}

const TRACK_COLORS = [
  '#ff2d00',
  '#2563eb',
  '#16a34a',
  '#9333ea',
  '#e11d48',
  '#d97706',
  '#0891b2',
  '#4f46e5',
]

const lidarHdLayers = {
  mnt: 'IGNF_LIDAR-HD_MNT_ELEVATION.ELEVATIONGRIDCOVERAGE.SHADOW',
  mns: 'IGNF_LIDAR-HD_MNS_ELEVATION.ELEVATIONGRIDCOVERAGE.SHADOW',
  mnh: 'IGNF_LIDAR-HD_MNH_ELEVATION.ELEVATIONGRIDCOVERAGE.SHADOW',
}

function getLidarHdTileUrl(layer: string) {
  return (
    'https://data.geopf.fr/wmts?' +
    'SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
    '&STYLE=normal&FORMAT=image/png&TILEMATRIXSET=PM' +
    '&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}' +
    `&LAYER=${layer}`
  )
}

function calculateDistanceMeters(
  pointA: [number, number],
  pointB: [number, number]
) {
  const earthRadius = 6371000
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180
  const latitudeA = toRadians(pointA[0])
  const latitudeB = toRadians(pointB[0])
  const latitudeDifference = toRadians(pointB[0] - pointA[0])
  const longitudeDifference = toRadians(pointB[1] - pointA[1])

  const calculation =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(latitudeA) *
      Math.cos(latitudeB) *
      Math.sin(longitudeDifference / 2) ** 2

  return (
    earthRadius *
    2 *
    Math.atan2(Math.sqrt(calculation), Math.sqrt(1 - calculation))
  )
}

function formatDuration(seconds: number | null) {
  if (seconds === null || seconds <= 0) return 'Indisponible'

  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)

  return hours > 0 ? `${hours} h ${minutes} min` : `${minutes} min`
}

function getTrackIds(id: string) {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '-')

  return {
    source: `gps-source-${safeId}`,
    arrowSource: `gps-arrow-source-${safeId}`,
    outline: `gps-outline-${safeId}`,
    line: `gps-line-${safeId}`,
    arrows: `gps-arrows-${safeId}`,
  }
}

function removeTrackLayers(map: MapLibreMap, id: string) {
  const ids = getTrackIds(id)

  if (map.getLayer(ids.arrows)) map.removeLayer(ids.arrows)
  if (map.getLayer(ids.line)) map.removeLayer(ids.line)
  if (map.getLayer(ids.outline)) map.removeLayer(ids.outline)
  if (map.getSource(ids.arrowSource)) map.removeSource(ids.arrowSource)
  if (map.getSource(ids.source)) map.removeSource(ids.source)
}

/** Tolère les différentes formes de réponse renvoyées par le service IGN. */
function parsePlaceSuggestions(data: unknown): PlaceSuggestion[] {
  if (!data || typeof data !== 'object') return []

  const response = data as {
    results?: unknown[]
    features?: unknown[]
  }
  const items = response.results ?? response.features ?? []

  return items.flatMap((item): PlaceSuggestion[] => {
    if (!item || typeof item !== 'object') return []

    const entry = item as Record<string, unknown>
    const properties =
      entry.properties && typeof entry.properties === 'object'
        ? (entry.properties as Record<string, unknown>)
        : entry

    const geometry =
      entry.geometry && typeof entry.geometry === 'object'
        ? (entry.geometry as { coordinates?: unknown })
        : undefined

    const coordinates = Array.isArray(geometry?.coordinates)
      ? geometry.coordinates
      : null

    const longitude = Number(
      properties.x ??
        properties.lon ??
        properties.longitude ??
        (coordinates ? coordinates[0] : NaN)
    )
    const latitude = Number(
      properties.y ??
        properties.lat ??
        properties.latitude ??
        (coordinates ? coordinates[1] : NaN)
    )

    const label = String(
      properties.fulltext ??
        properties.fullText ??
        properties.label ??
        properties.name ??
        properties.text ??
        ''
    ).trim()

    if (
      !label ||
      !Number.isFinite(longitude) ||
      !Number.isFinite(latitude)
    ) {
      return []
    }

    return [{ label, longitude, latitude }]
  })
}

function ElevationProfile({ points }: { points: GpsPoint[] }) {
  let distanceMeters = 0

  const profile = points
    .map((point, index) => {
      if (index > 0) {
        distanceMeters += calculateDistanceMeters(
          points[index - 1].position,
          point.position
        )
      }

      return { distance: distanceMeters, elevation: point.elevation }
    })
    .filter(
      (point): point is { distance: number; elevation: number } =>
        point.elevation !== null
    )

  if (profile.length < 2) {
    return (
      <p style={{ fontSize: 12, opacity: 0.7 }}>
        Profil indisponible : trop peu de points avec une altitude.
      </p>
    )
  }

  const width = 320
  const height = 120
  const padding = 12
  const distances = profile.map((point) => point.distance)
  const elevations = profile.map((point) => point.elevation)
  const minDistance = Math.min(...distances)
  const maxDistance = Math.max(...distances)
  const minElevation = Math.min(...elevations)
  const maxElevation = Math.max(...elevations)
  const distanceRange = maxDistance - minDistance || 1
  const elevationRange = maxElevation - minElevation || 1

  const coordinates = profile.map((point) => {
    const x =
      padding +
      ((point.distance - minDistance) / distanceRange) *
        (width - padding * 2)
    const y =
      height -
      padding -
      ((point.elevation - minElevation) / elevationRange) *
        (height - padding * 2)

    return `${x},${y}`
  })

  return (
    <div style={{ marginTop: 18 }}>
      <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>Profil d’altitude</h3>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Profil d’altitude de la trace GPS"
        style={{ display: 'block', width: '100%' }}
      >
        <polyline
          points={coordinates.join(' ')}
          fill="none"
          stroke="#e17d43"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 11,
          opacity: 0.7,
        }}
      >
        <span>{Math.round(minElevation)} m</span>
        <span>{(maxDistance / 1000).toFixed(2)} km</span>
        <span>{Math.round(maxElevation)} m</span>
      </div>
    </div>
  )
}

function App() {
  const mapRef = useRef<MapRef>(null)
  const nextTrackIdRef = useRef(0)
  const gpsLoadIdRef = useRef(0)
  const searchRequestIdRef = useRef(0)
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [mapReady, setMapReady] = useState(false)
  const [tracks, setTracks] = useState<GpsTrack[]>([])
  const [showMNT, setShowMNT] = useState(false)
  const [showMNS, setShowMNS] = useState(false)
  const [showMNH, setShowMNH] = useState(false)
  const [lidarOpacity, setLidarOpacity] = useState(75)
  const [reliefExaggeration, setReliefExaggeration] = useState(1.3)
  const [show3D, setShow3D] = useState(true)
  const [theme, setTheme] = useState(
    () => localStorage.getItem('relief-theme') ?? 'vert'
  )
  const [searchText, setSearchText] = useState('')
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([])
  const [searchMessage, setSearchMessage] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [activeSuggestion, setActiveSuggestion] = useState(0)

  useEffect(() => {
    try {
      const saved = localStorage.getItem('relief-project-settings')
      if (!saved) return

      const settings = JSON.parse(saved) as ProjectSettings

      if (typeof settings.theme === 'string') setTheme(settings.theme)
      if (typeof settings.showMNT === 'boolean') setShowMNT(settings.showMNT)
      if (typeof settings.showMNS === 'boolean') setShowMNS(settings.showMNS)
      if (typeof settings.showMNH === 'boolean') setShowMNH(settings.showMNH)
      if (typeof settings.show3D === 'boolean') setShow3D(settings.show3D)

      if (
        typeof settings.lidarOpacity === 'number' &&
        settings.lidarOpacity >= 0 &&
        settings.lidarOpacity <= 100
      ) {
        setLidarOpacity(settings.lidarOpacity)
      }

      if (
        typeof settings.reliefExaggeration === 'number' &&
        settings.reliefExaggeration >= 0 &&
        settings.reliefExaggeration <= 3
      ) {
        setReliefExaggeration(settings.reliefExaggeration)
      }
    } catch {
      console.warn('Impossible de restaurer les réglages du projet.')
    }
  }, [])

  useEffect(() => {
    const query = searchText.trim()
    const requestId = ++searchRequestIdRef.current

    if (searchTimerRef.current) clearTimeout(searchTimerRef.current)

    if (query.length < 3) {
      setSuggestions([])
      setSearchMessage('')
      return
    }

    setSearchMessage('Recherche en cours…')
    searchTimerRef.current = setTimeout(async () => {
      try {
        const url = new URL('https://data.geopf.fr/geocodage/completion/')
        url.searchParams.set('text', query)
        url.searchParams.set('terr', 'METROPOLE')
        url.searchParams.set('maximumResponses', '6')

        const response = await fetch(url.toString())
        if (!response.ok) throw new Error('La recherche a échoué.')

        const data: unknown = await response.json()
        if (requestId !== searchRequestIdRef.current) return

        const results = parsePlaceSuggestions(data)
        setSuggestions(results)
        setActiveSuggestion(0)
        setSearchMessage(
          results.length > 0 ? '' : 'Aucun résultat. Essayez un autre nom.'
        )
      } catch {
        if (requestId !== searchRequestIdRef.current) return
        setSuggestions([])
        setSearchMessage('Recherche indisponible. Réessayez dans un instant.')
      }
    }, 300)

    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current)
    }
  }, [searchText])

  const mapStyle = useMemo(
    () => ({
      version: 8 as const,
      sources: {
        osm: {
          type: 'raster' as const,
          tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
          tileSize: 256,
          attribution: '© OpenStreetMap contributors',
          maxzoom: 19,
        },
        'terrain-dem': {
          type: 'raster-dem' as const,
          url: 'https://tiles.mapterhorn.com/tilejson.json',
          tileSize: 256,
        },
        'lidar-mnt': {
          type: 'raster' as const,
          tiles: [getLidarHdTileUrl(lidarHdLayers.mnt)],
          tileSize: 256,
          attribution: '© IGN — LiDAR HD',
        },
        'lidar-mns': {
          type: 'raster' as const,
          tiles: [getLidarHdTileUrl(lidarHdLayers.mns)],
          tileSize: 256,
        },
        'lidar-mnh': {
          type: 'raster' as const,
          tiles: [getLidarHdTileUrl(lidarHdLayers.mnh)],
          tileSize: 256,
        },
      },
      layers: [{ id: 'osm', type: 'raster' as const, source: 'osm' }],
    }),
    []
  )

  function applyViewMode(nextIs3D: boolean) {
    const map = mapRef.current?.getMap()
    if (!map) return

    const apply = () => {
      map.stop()

      if (nextIs3D) {
        map.dragRotate.enable()
        map.touchPitch.enable()
        map.setTerrain({
          source: 'terrain-dem',
          exaggeration: reliefExaggeration,
        })
        map.easeTo({ pitch: 45, duration: 500, essential: true })
      } else {
        map.dragRotate.disable()
        map.touchPitch.disable()
        map.setTerrain(null)
        map.jumpTo({ pitch: 0, bearing: 0 })
      }
    }

    if (map.isStyleLoaded()) {
      apply()
    } else {
      map.once('load', apply)
    }
  }

  function changeViewMode(nextIs3D: boolean) {
    setShow3D(nextIs3D)
    applyViewMode(nextIs3D)
  }

  function selectSuggestion(suggestion: PlaceSuggestion) {
    setSearchText(suggestion.label)
    setSuggestions([])
    setSearchMessage('')
    setSearchOpen(false)

    const map = mapRef.current?.getMap()
    map?.flyTo({
      center: [suggestion.longitude, suggestion.latitude],
      zoom: 13,
      duration: 1200,
      essential: true,
    })
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' && suggestions.length > 0) {
      event.preventDefault()
      setActiveSuggestion((index) => (index + 1) % suggestions.length)
    } else if (event.key === 'ArrowUp' && suggestions.length > 0) {
      event.preventDefault()
      setActiveSuggestion(
        (index) => (index - 1 + suggestions.length) % suggestions.length
      )
    } else if (event.key === 'Enter' && suggestions.length > 0) {
      event.preventDefault()
      selectSuggestion(suggestions[activeSuggestion] ?? suggestions[0])
    } else if (event.key === 'Escape') {
      setSearchOpen(false)
    }
  }

  function focusTrack(track: GpsTrack) {
    const map = mapRef.current?.getMap()
    if (!map || track.points.length === 0) return

    const longitudes = track.points.map((point) => point.position[1])
    const latitudes = track.points.map((point) => point.position[0])

    map.fitBounds(
      [
        [Math.min(...longitudes), Math.min(...latitudes)],
        [Math.max(...longitudes), Math.max(...latitudes)],
      ],
      {
        padding: 80,
        duration: 900,
        maxZoom: 16,
        pitch: show3D ? 45 : 0,
        bearing: 0,
      }
    )
  }

  useEffect(() => {
    if (mapReady) applyViewMode(show3D)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady])

  useEffect(() => {
    if (!mapReady || !show3D) return

    const map = mapRef.current?.getMap()
    if (!map) return

    const updateTerrain = () => {
      map.setTerrain({
        source: 'terrain-dem',
        exaggeration: reliefExaggeration,
      })
    }

    if (map.isStyleLoaded()) {
      updateTerrain()
    } else {
      map.once('load', updateTerrain)

      return () => {
        map.off('load', updateTerrain)
      }
    }
  }, [mapReady, show3D, reliefExaggeration])

  useEffect(() => {
    if (!mapReady) return

    const map = mapRef.current?.getMap()
    if (!map) return

    let cancelled = false

    const drawTracks = () => {
      if (cancelled || !map.isStyleLoaded()) return

      tracks.forEach((track) => removeTrackLayers(map, track.id))

      tracks.forEach((track) => {
        if (!track.visible || track.points.length < 2) return

        const ids = getTrackIds(track.id)

        const segments = track.points.slice(1).map((point, index) => {
          const previousPoint = track.points[index]
          const distance = calculateDistanceMeters(
            previousPoint.position,
            point.position
          )
          const hasElevation =
            previousPoint.elevation !== null && point.elevation !== null
          const slope =
            hasElevation && distance >= 3
              ? ((point.elevation! - previousPoint.elevation!) / distance) *
                100
              : null

          return {
            type: 'Feature' as const,
            properties: { slope },
            geometry: {
              type: 'LineString' as const,
              coordinates: [
                [previousPoint.position[1], previousPoint.position[0]],
                [point.position[1], point.position[0]],
              ],
            },
          }
        })

        if (segments.length === 0) return

        map.addSource(ids.source, {
          type: 'geojson',
          tolerance: 0,
          data: { type: 'FeatureCollection', features: segments },
        })

        map.addSource(ids.arrowSource, {
          type: 'geojson',
          tolerance: 0,
          data: {
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'LineString',
              coordinates: track.points.map((point) => [
                point.position[1],
                point.position[0],
              ]),
            },
          },
        })

        map.addLayer({
          id: ids.outline,
          type: 'line',
          source: ids.source,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': '#ffffff',
            'line-width': [
              'interpolate',
              ['linear'],
              ['zoom'],
              3, 5,
              8, 8,
              14, 12,
            ],
            'line-opacity': 1,
          },
        })

        map.addLayer({
          id: ids.line,
          type: 'line',
          source: ids.source,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': [
              'case',
              ['==', ['get', 'slope'], null],
              '#9ca3af',
              ['<', ['get', 'slope'], -12],
              '#1d4ed8',
              ['<', ['get', 'slope'], -6],
              '#38bdf8',
              ['<', ['get', 'slope'], 6],
              '#22c55e',
              ['<', ['get', 'slope'], 12],
              '#f59e0b',
              '#ef4444',
            ],
            'line-width': [
              'interpolate',
              ['linear'],
              ['zoom'],
              3, 3,
              8, 5,
              14, 8,
            ],
            'line-opacity': 1,
          },
        })

        // Les flèches suivent l’ordre des points du fichier GPX.
        map.addLayer({
          id: ids.arrows,
          type: 'symbol',
          source: ids.arrowSource,
          layout: {
            'symbol-placement': 'line',
            'symbol-spacing': 120,
            'text-field': '➤',
            'text-size': 16,
            'text-keep-upright': false,
            'text-rotation-alignment': 'map',
            'text-pitch-alignment': 'map',
            'text-allow-overlap': true,
            'text-ignore-placement': true,
          },
          paint: {
            'text-color': '#111827',
            'text-halo-color': '#ffffff',
            'text-halo-width': 2,
          },
        })
      })
    }

    if (map.isStyleLoaded()) {
      drawTracks()
    } else {
      map.once('load', drawTracks)
    }

    return () => {
      cancelled = true
      tracks.forEach((track) => removeTrackLayers(map, track.id))
    }
  }, [mapReady, tracks, showMNT, showMNS, showMNH])

  useEffect(() => {
    if (!mapReady || tracks.length === 0) return

    const map = mapRef.current?.getMap()
    if (!map) return

    const latestTrack = tracks[tracks.length - 1]
    const longitudes = latestTrack.points.map((point) => point.position[1])
    const latitudes = latestTrack.points.map((point) => point.position[0])

    map.fitBounds(
      [
        [Math.min(...longitudes), Math.min(...latitudes)],
        [Math.max(...longitudes), Math.max(...latitudes)],
      ],
      {
        padding: 80,
        duration: 800,
        maxZoom: 16,
        pitch: show3D ? 45 : 0,
        bearing: 0,
      }
    )
  }, [mapReady, tracks.length, show3D])

  function changeTheme(value: string) {
    setTheme(value)
    localStorage.setItem('relief-theme', value)
  }

  function saveProject() {
    const settings: ProjectSettings = {
      theme,
      showMNT,
      showMNS,
      showMNH,
      lidarOpacity,
      show3D,
      reliefExaggeration,
    }

    try {
      localStorage.setItem('relief-project-settings', JSON.stringify(settings))
      alert('Réglages du projet enregistrés.')
    } catch {
      alert('Impossible d’enregistrer les réglages sur cet appareil.')
    }
  }

  async function handleGpsFileChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const files = Array.from(input.files ?? [])
    if (files.length === 0) return

    const loadId = ++gpsLoadIdRef.current

    try {
      const newTracks: GpsTrack[] = []

      for (const file of files) {
        const text = await file.text()
        if (loadId !== gpsLoadIdRef.current) return

        const xml = new DOMParser().parseFromString(text, 'application/xml')

        if (xml.querySelector('parsererror')) {
          alert(`Le fichier « ${file.name} » ne semble pas être un GPX valide.`)
          continue
        }

        const gpxPoints = Array.from(xml.getElementsByTagName('*')).filter(
          (element) =>
            element.localName === 'trkpt' || element.localName === 'rtept'
        )

        const parsedPoints: GpsPoint[] = gpxPoints
          .map((point) => {
            const children = Array.from(point.getElementsByTagName('*'))
            const latitude = Number(point.getAttribute('lat'))
            const longitude = Number(point.getAttribute('lon'))
            const elevationText = children.find(
              (element) => element.localName === 'ele'
            )?.textContent
            const timeText = children.find(
              (element) => element.localName === 'time'
            )?.textContent
            const elevation =
              elevationText && Number.isFinite(Number(elevationText))
                ? Number(elevationText)
                : null
            const parsedTime = timeText ? Date.parse(timeText) : NaN

            return {
              position: [latitude, longitude] as [number, number],
              elevation,
              time: Number.isFinite(parsedTime) ? parsedTime : null,
            }
          })
          .filter(
            (point) =>
              Number.isFinite(point.position[0]) &&
              Number.isFinite(point.position[1]) &&
              Math.abs(point.position[0]) <= 90 &&
              Math.abs(point.position[1]) <= 180
          )

        if (parsedPoints.length < 2) {
          alert(
            `Le fichier « ${file.name} » ne contient pas assez de points pour tracer une ligne.`
          )
          continue
        }

        let totalDistanceMeters = 0
        let elevationGainMeters = 0
        let hasElevation = false
        let maxSpeedKmh: number | null = null

        for (let index = 1; index < parsedPoints.length; index++) {
          const previousPoint = parsedPoints[index - 1]
          const currentPoint = parsedPoints[index]
          const segmentDistance = calculateDistanceMeters(
            previousPoint.position,
            currentPoint.position
          )
          totalDistanceMeters += segmentDistance

          if (previousPoint.time !== null && currentPoint.time !== null) {
            const elapsedSeconds =
              (currentPoint.time - previousPoint.time) / 1000
            if (elapsedSeconds > 0) {
              const speedKmh = (segmentDistance / elapsedSeconds) * 3.6
              maxSpeedKmh =
                maxSpeedKmh === null
                  ? speedKmh
                  : Math.max(maxSpeedKmh, speedKmh)
            }
          }

          if (
            previousPoint.elevation !== null &&
            currentPoint.elevation !== null
          ) {
            hasElevation = true
            const difference =
              currentPoint.elevation - previousPoint.elevation
            if (difference > 0) elevationGainMeters += difference
          }
        }

        const validTimes = parsedPoints
          .map((point) => point.time)
          .filter((time): time is number => time !== null)
        const durationSeconds =
          validTimes.length >= 2
            ? Math.round(
                (Math.max(...validTimes) - Math.min(...validTimes)) / 1000
              )
            : null
        const id = `track-${Date.now()}-${nextTrackIdRef.current++}`

        newTracks.push({
          id,
          name: file.name,
          color:
            TRACK_COLORS[
              (tracks.length + newTracks.length) % TRACK_COLORS.length
            ],
          visible: true,
          points: parsedPoints,
          stats: {
            distanceKm: totalDistanceMeters / 1000,
            elevationGain: hasElevation ? elevationGainMeters : null,
            durationSeconds,
            maxSpeedKmh,
          },
        })
      }

      if (loadId !== gpsLoadIdRef.current || newTracks.length === 0) return
      setTracks((currentTracks) => [...currentTracks, ...newTracks])
    } catch (error) {
      if (loadId === gpsLoadIdRef.current) {
        console.error('Erreur lors de la lecture du GPX :', error)
        alert('Impossible de lire un ou plusieurs fichiers GPX.')
      }
    } finally {
      input.value = ''
    }
  }

  function updateTrack(id: string, updates: Partial<GpsTrack>) {
    setTracks((currentTracks) =>
      currentTracks.map((track) =>
        track.id === id ? { ...track, ...updates } : track
      )
    )
  }

  function deleteTrack(id: string) {
    setTracks((currentTracks) =>
      currentTracks.filter((track) => track.id !== id)
    )
  }

  return (
    <main className={`app theme-${theme}`}>
      <header className="topbar">
        <a
          className="brand bullit-brand"
          href="#"
          aria-label="Bullit Terrain, accueil"
        >
          <img
            className="bullit-brand__mascot"
            src="/new-bullit.png"
            alt=""
            style={{ width: 62, height: 62, objectFit: 'contain' }}
          />
          <span className="bullit-brand__name">
            BULLIT<span className="bullit-brand__light"> Terrain</span>
          </span>
        </a>

        <div className="project-name">
          <span className="status-dot" />
          <span>Mon espace de travail</span>
        </div>

        <div className="header-actions">
          <label className="theme-picker">
            <span>Thème</span>
            <select
              value={theme}
              onChange={(event) => changeTheme(event.target.value)}
              aria-label="Choisir le thème"
            >
              <option value="vert">Vert</option>
              <option value="bleu">Bleu</option>
              <option value="noir">Noir</option>
            </select>
          </label>

          <button className="top-button" type="button" onClick={saveProject}>
            Enregistrer le projet
          </button>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar">
          <div className="side-heading">
            <div>
              <span className="eyebrow">OUTILS</span>
              <h1>Explorer</h1>
            </div>
            <span className="menu-icon">☰</span>
          </div>

          <section className="panel">
            <h2>Traces GPS / VTT</h2>
            <p>Importez une ou plusieurs sorties enregistrées avec votre GPS.</p>

            <label className="upload-button secondary">
              <span>＋</span> Importer des traces
              <input
                type="file"
                accept=".gpx,application/gpx+xml,application/xml,text/xml"
                multiple
                onChange={handleGpsFileChange}
              />
            </label>

            <span className="file-hint">Format pris en charge : GPX</span>

            {tracks.length === 0 && (
              <p style={{ fontSize: 12, opacity: 0.7 }}>
                Aucune trace importée.
              </p>
            )}

            <div style={{ display: 'grid', gap: 12, marginTop: 14 }}>
              {tracks.map((track) => (
                <article
                  key={track.id}
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: 'rgba(128, 128, 128, 0.12)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={track.visible}
                      onChange={(event) =>
                        updateTrack(track.id, { visible: event.target.checked })
                      }
                      aria-label={`Afficher ${track.name}`}
                    />
                    <span
                      title={`Couleur de ${track.name}`}
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: '50%',
                        backgroundColor: track.color,
                        flex: '0 0 auto',
                      }}
                    />
                    <strong
                      title={track.name}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        fontSize: 13,
                      }}
                    >
                      {track.name}
                    </strong>
                    <input
                      type="color"
                      value={track.color}
                      onChange={(event) =>
                        updateTrack(track.id, { color: event.target.value })
                      }
                      aria-label={`Changer la couleur de ${track.name}`}
                      title="Changer la couleur"
                      style={{
                        width: 30,
                        height: 30,
                        padding: 2,
                        border: 0,
                        background: 'transparent',
                        cursor: 'pointer',
                      }}
                    />

                    <button
                      type="button"
                      onClick={() => focusTrack(track)}
                      aria-label={`Recentrer la carte sur ${track.name}`}
                      title="Recentrer et ajuster le zoom"
                      style={{
                        border: 0,
                        background: 'transparent',
                        cursor: 'pointer',
                        fontSize: 18,
                      }}
                    >
                      ⌖
                    </button>

                    <button
                      type="button"
                      onClick={() => deleteTrack(track.id)}
                      aria-label={`Supprimer ${track.name}`}
                      title="Supprimer la trace"
                      style={{
                        border: 0,
                        background: 'transparent',
                        cursor: 'pointer',
                        fontSize: 18,
                      }}
                    >
                      ×
                    </button>
                  </div>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: 8,
                      marginTop: 10,
                      fontSize: 12,
                    }}
                  >
                    <span>
                      Distance :{' '}
                      <strong>{track.stats.distanceKm.toFixed(2)} km</strong>
                    </span>
                    <span>
                      Durée :{' '}
                      <strong>
                        {formatDuration(track.stats.durationSeconds)}
                      </strong>
                    </span>
                    <span>
                      Dénivelé :{' '}
                      <strong>
                        {track.stats.elevationGain === null
                          ? 'Indisponible'
                          : `${Math.round(track.stats.elevationGain)} m`}
                      </strong>
                    </span>
                    <span>
                      Vitesse max. :{' '}
                      <strong>
                        {track.stats.maxSpeedKmh === null
                          ? 'Indisponible'
                          : `${track.stats.maxSpeedKmh.toFixed(1)} km/h`}
                      </strong>
                    </span>
                  </div>

                  <ElevationProfile points={track.points} />
                </article>
              ))}
            </div>
          </section>

          <section className="panel layers">
            <h2>Couches LiDAR</h2>

            <label className="layer-row">
              <span>MNT — terrain</span>
              <input
                type="checkbox"
                checked={showMNT}
                onChange={(event) => setShowMNT(event.target.checked)}
              />
            </label>

            <label className="layer-row">
              <span>MNS — terrain et sursol</span>
              <input
                type="checkbox"
                checked={showMNS}
                onChange={(event) => setShowMNS(event.target.checked)}
              />
            </label>

            <label className="layer-row">
              <span>MNH — hauteur du sursol</span>
              <input
                type="checkbox"
                checked={showMNH}
                onChange={(event) => setShowMNH(event.target.checked)}
              />
            </label>

            <div className="layer-opacity">
              <label htmlFor="lidar-opacity">
                Opacité <strong>{lidarOpacity}%</strong>
              </label>
              <input
                id="lidar-opacity"
                type="range"
                min="0"
                max="100"
                value={lidarOpacity}
                onChange={(event) =>
                  setLidarOpacity(Number(event.target.value))
                }
              />
            </div>

            <div className="layer-opacity">
              <label htmlFor="relief-exaggeration">
                Intensité du relief{' '}
                <strong>{reliefExaggeration.toFixed(1)}×</strong>
              </label>
              <input
                id="relief-exaggeration"
                type="range"
                min="0"
                max="3"
                step="0.1"
                value={reliefExaggeration}
                onChange={(event) =>
                  setReliefExaggeration(Number(event.target.value))
                }
                disabled={!show3D}
              />
            </div>

            <label className="layer-row">
              <span>Relief 3D</span>
              <input
                type="checkbox"
                checked={show3D}
                onChange={(event) => changeViewMode(event.target.checked)}
              />
            </label>
          </section>

          <div className="sidebar-note">
            <span>ⓘ</span>
            <p>
              En 3D, maintiens le clic droit et déplace la souris pour incliner
              ou tourner la carte. En 2D, la vue revient à plat, orientée au
              nord.
            </p>
          </div>
        </aside>

        <section className="map-area">
          <div className="map-toolbar">
            <div className="location-search" style={{ position: 'relative' }}>
              <span aria-hidden="true">⌕</span>
              <input
                aria-label="Rechercher une commune ou un lieu"
                placeholder="Rechercher une commune ou un lieu…"
                value={searchText}
                onChange={(event) => {
                  setSearchText(event.target.value)
                  setSearchOpen(true)
                }}
                onFocus={() => setSearchOpen(true)}
                onKeyDown={handleSearchKeyDown}
                autoComplete="off"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={searchOpen && suggestions.length > 0}
                aria-controls="place-suggestions"
              />

              {searchOpen &&
                (suggestions.length > 0 || searchMessage) && (
                  <div
                    id="place-suggestions"
                    role="listbox"
                    style={{
                      position: 'absolute',
                      zIndex: 20,
                      top: 'calc(100% + 6px)',
                      left: 0,
                      right: 0,
                      overflow: 'hidden',
                      border: '1px solid rgba(128, 128, 128, 0.35)',
                      borderRadius: 8,
                      background: theme === 'vert' ? '#fff' : '#222b26',
                      boxShadow: '0 8px 24px rgba(0, 0, 0, 0.2)',
                    }}
                  >
                    {suggestions.map((suggestion, index) => (
                      <button
                        key={`${suggestion.label}-${suggestion.longitude}-${suggestion.latitude}`}
                        type="button"
                        role="option"
                        aria-selected={index === activeSuggestion}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => selectSuggestion(suggestion)}
                        style={{
                          display: 'block',
                          width: '100%',
                          padding: '10px 12px',
                          border: 0,
                          borderBottom:
                            index < suggestions.length - 1
                              ? '1px solid rgba(128, 128, 128, 0.2)'
                              : 0,
                          color: 'inherit',
                          background:
                            index === activeSuggestion
                              ? 'rgba(100, 150, 110, 0.18)'
                              : 'transparent',
                          textAlign: 'left',
                          cursor: 'pointer',
                          font: 'inherit',
                          fontSize: 12,
                        }}
                      >
                        {suggestion.label}
                      </button>
                    ))}
                    {suggestions.length === 0 && searchMessage && (
                      <div
                        style={{
                          padding: '10px 12px',
                          color: 'inherit',
                          fontSize: 12,
                        }}
                      >
                        {searchMessage}
                      </div>
                    )}
                  </div>
                )}
            </div>

            <button
              className={`view-button ${
                show3D ? 'view-button--3d' : 'view-button--2d'
              }`}
              type="button"
              aria-label={`Mode ${show3D ? '3D' : '2D'} actif. Passer en mode ${
                show3D ? '2D' : '3D'
              }`}
              aria-pressed={show3D}
              onClick={() => changeViewMode(!show3D)}
            >
              <span className="view-button__dot" aria-hidden="true" />
              <strong>{show3D ? '3D' : '2D'}</strong>
              <span className="view-button__action">
                {show3D ? 'Passer en 2D' : 'Passer en 3D'}
              </span>
            </button>
          </div>

          <div className="map">
            <Map
              ref={mapRef}
              initialViewState={{
                longitude: 2.4,
                latitude: 46.6,
                zoom: 5.5,
                pitch: show3D ? 45 : 0,
                bearing: 0,
              }}
              mapStyle={mapStyle}
              maxPitch={75}
              dragRotate={show3D}
              pitchWithRotate={show3D}
              touchPitch={show3D}
              touchZoomRotate
              style={{ width: '100%', height: '100%' }}
              onLoad={() => setMapReady(true)}
            >
              <NavigationControl
                position="top-right"
                showZoom
                showCompass
                visualizePitch
              />

              {showMNT && (
                <Layer
                  id="lidar-mnt-layer"
                  type="raster"
                  source="lidar-mnt"
                  paint={{ 'raster-opacity': lidarOpacity / 100 }}
                />
              )}

              {showMNS && (
                <Layer
                  id="lidar-mns-layer"
                  type="raster"
                  source="lidar-mns"
                  paint={{
                    'raster-opacity': lidarOpacity / 100,
                    'raster-hue-rotate': 25,
                    'raster-saturation': 0.25,
                  }}
                />
              )}

              {showMNH && (
                <Layer
                  id="lidar-mnh-layer"
                  type="raster"
                  source="lidar-mnh"
                  paint={{
                    'raster-opacity': lidarOpacity / 100,
                    'raster-hue-rotate': 95,
                    'raster-saturation': 0.35,
                  }}
                />
              )}
            </Map>
          </div>

          <footer className="bottom-bar">
            <span>PRÊT À EXPLORER</span>
            <span>
              {tracks.length > 0
                ? `${tracks.length} trace${tracks.length > 1 ? 's' : ''} chargée${
                    tracks.length > 1 ? 's' : ''
                  }`
                : 'Importez une trace GPX pour commencer'}
            </span>
            <span>France métropolitaine</span>
          </footer>
        </section>
      </div>
    </main>
  )
}

export default App