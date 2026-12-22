package speedtest

import "testing"

func TestPeakCarriesWhatIsStillOpenIntoTheNextStage(t *testing.T) {
	var open peak
	first, second := open.enter(), open.enter()
	first()
	if most := open.take(); most != 2 {
		t.Errorf("first stage: got %d", most)
	}
	if most := open.take(); most != 1 {
		t.Errorf("second stage: got %d", most)
	}
	second()
	open.enter()()
	if most := open.take(); most != 1 {
		t.Errorf("third stage: got %d", most)
	}
	if most := open.take(); most != 0 {
		t.Errorf("nothing open: got %d", most)
	}
}
