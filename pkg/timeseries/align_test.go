package timeseries

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
)

func pointsAt(points ...[2]float64) TimeSeries {
	ts := NewTimeSeries()
	for _, p := range points {
		value := p[1]
		ts = append(ts, TimePoint{Time: time.Unix(int64(p[0]), 0), Value: &value})
	}
	return ts
}

func TestHoldLastValue(t *testing.T) {
	t.Run("holds each value until the next one and until the end", func(t *testing.T) {
		ts := pointsAt([2]float64{0, 1}, [2]float64{3600, 5})
		assert.Equal(t,
			pointsAt([2]float64{0, 1}, [2]float64{3599, 1}, [2]float64{3600, 5}, [2]float64{7200, 5}),
			ts.HoldLastValue(time.Minute, time.Unix(7200, 0)))
	})

	t.Run("leaves regular points alone", func(t *testing.T) {
		ts := pointsAt([2]float64{0, 1}, [2]float64{60, 2}, [2]float64{121, 3})
		assert.Equal(t, ts, ts.HoldLastValue(90*time.Second, time.Unix(150, 0)))
	})

	t.Run("keeps an empty series empty", func(t *testing.T) {
		assert.Empty(t, NewTimeSeries().HoldLastValue(time.Minute, time.Unix(60, 0)))
	})
}

func TestRepeatInGaps(t *testing.T) {
	ts := pointsAt([2]float64{0, 1}, [2]float64{35, 5})
	ts = append(ts, TimePoint{Time: time.Unix(40, 0)}, TimePoint{Time: time.Unix(55, 0)})

	expected := pointsAt([2]float64{0, 1}, [2]float64{10, 1}, [2]float64{20, 1}, [2]float64{30, 1}, [2]float64{35, 5})
	// Values removed by a function stay removed
	expected = append(expected, TimePoint{Time: time.Unix(40, 0)}, TimePoint{Time: time.Unix(50, 0)}, TimePoint{Time: time.Unix(55, 0)})
	assert.Equal(t, expected, ts.RepeatInGaps(10*time.Second))
}
