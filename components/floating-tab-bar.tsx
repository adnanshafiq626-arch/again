import { MaterialIcons } from '@expo/vector-icons';
import { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  interpolate, interpolateColor, ReduceMotion, useAnimatedStyle,
  useSharedValue, withSpring, withTiming,
} from 'react-native-reanimated';

const destinations = [
  { name: 'Overview', label: 'Overview', icon: 'space-dashboard', labelWidth: 76 },
  { name: 'Subscriptions', label: 'Subs', icon: 'subscriptions', labelWidth: 49 },
  { name: 'Stats', label: 'Stats', icon: 'bar-chart', labelWidth: 46 },
] as const;

export type Destination = typeof destinations[number]['name'];

export function FloatingTabBar({ selected, onSelect, boldSurface = false }: {
  selected: Destination;
  boldSurface?: boolean;
  onSelect: (name: Destination) => void;
}) {
  return <View accessibilityRole="tablist" style={[styles.rail, boldSurface && styles.boldRail]}>
    {destinations.map(item => <Tab key={item.label} item={item} selected={selected === item.name} onSelect={onSelect} boldSurface={boldSurface} />)}
  </View>;
}

function Tab({ item, selected, onSelect, boldSurface }: {
  item: typeof destinations[number];
  selected: boolean;
  boldSurface: boolean;
  onSelect: (name: Destination) => void;
}) {
  const expansion = useSharedValue(selected ? 1 : 0);
  const pressScale = useSharedValue(1);

  useEffect(() => {
    expansion.set(withSpring(selected ? 1 : 0, {
      damping: 23, stiffness: 310, mass: 0.86, overshootClamping: true,
      reduceMotion: ReduceMotion.System,
    }));
  }, [expansion, selected]);

  const slot = useAnimatedStyle(() => ({ flex: interpolate(expansion.value, [0, 1], [1, 2.8]) }));
  const capsule = useAnimatedStyle(() => ({
    opacity: expansion.value,
    transform: [{ scale: pressScale.value * interpolate(expansion.value, [0, 1], [0.88, 1]) }],
  }));
  const face = useAnimatedStyle(() => ({
    opacity: interpolate(expansion.value, [0, 1], [0.72, 1]),
    transform: [{ scale: pressScale.value }],
  }));
  const label = useAnimatedStyle(() => ({
    width: expansion.value * item.labelWidth,
    opacity: interpolate(expansion.value, [0.2, 0.85], [0, 1], 'clamp'),
    transform: [{ translateX: interpolate(expansion.value, [0, 1], [-5, 0]) }],
  }));
  const labelStyle = useAnimatedStyle(() => ({
    color: interpolateColor(expansion.value, [0, 1], ['#645F69', '#211D27']),
  }));

  return <Animated.View style={[styles.slot, slot]}>
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={item.label}
      accessibilityState={{ selected }}
      style={styles.touch}
      onPressIn={() => { pressScale.set(withTiming(0.93, { duration: 90, reduceMotion: ReduceMotion.System })); }}
      onPressOut={() => { pressScale.set(withSpring(1, { damping: 15, stiffness: 400, reduceMotion: ReduceMotion.System })); }}
      onPress={() => {
        if (selected) return;
        onSelect(item.name);
      }}
    >
      <Animated.View pointerEvents="none" style={[styles.capsule, boldSurface && styles.boldCapsule, capsule]} />
      <Animated.View pointerEvents="none" style={[styles.face, face]}>
        <MaterialIcons name={item.icon} size={23} color="#393340" />
        <Animated.View style={[styles.labelWindow, label]}>
          <Animated.Text numberOfLines={1} allowFontScaling={false} style={[styles.label, labelStyle, { width: item.labelWidth }]}>
            {item.label}
          </Animated.Text>
        </Animated.View>
      </Animated.View>
    </Pressable>
  </Animated.View>;
}

const styles = StyleSheet.create({
  rail: { alignSelf: 'center', width: '100%', maxWidth: 260, flexDirection: 'row', height: 56,
    padding: 5, gap: 3, borderRadius: 28, backgroundColor: '#E7E3EB',
    elevation: 1, shadowColor: '#292333', shadowOpacity: 0.06, shadowRadius: 5, shadowOffset: { width: 0, height: 2 } },
  boldRail: { backgroundColor: '#F2DFF7' },
  boldCapsule: { backgroundColor: '#FFFFFFA6', borderWidth: StyleSheet.hairlineWidth, borderColor: '#FFFFFFD9' },
  slot: { minWidth: 46 },
  touch: { flex: 1, justifyContent: 'center', alignItems: 'center', borderRadius: 24 },
  capsule: { ...StyleSheet.absoluteFill, backgroundColor: '#FFFFFF', borderRadius: 24 },
  face: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', maxWidth: '100%', overflow: 'hidden' },
  labelWindow: { overflow: 'hidden' },
  label: { fontFamily: 'CadenceBold', fontSize: 14, letterSpacing: -0.32, paddingLeft: 7, includeFontPadding: false },
});
