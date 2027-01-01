package GeneratedMaps;
# SPADS plugin for maps that are not published. BAR's lobby only starts a game when every team has a start
# box, and it knows boxes and its Change Map list for published maps only. This gives every map its boxes
# and switches the room to the map that the owner chose on the web page.

use warnings;
use strict;

use JSON::PP;
use SpadsPluginApi;

use constant CHECK_INTERVAL_S => 3;
# Sides are left, top, right, bottom, from 0 to 200.
my @OPPOSITE_SIDES = ('0 0 40 200', '160 0 200 200');
my @CORNERS = ('0 0 52 52', '148 148 200 200', '148 0 200 52', '0 148 52 200');
my $WHOLE_MAP = '0 0 200 200';

my %globalPluginParams = (mapsFile => ['notNull']);

sub getVersion { return '1.0' }
sub getRequiredSpadsVersion { return '0.13.32' }
sub getParams { return [\%globalPluginParams, {}] }

sub new {
  my $class = shift;
  addTimer('chosenMap', CHECK_INTERVAL_S, CHECK_INTERVAL_S, \&showChosenMap);
  slog('Start boxes come from the maps', 3);
  return bless {shownChoice => 0}, $class;
}

sub onUnload { removeTimer('chosenMap') }

# What lib/BarServer/Maps.pm knows about the maps: {boxes => {name => [...]}, chosen => {name, number}}.
sub readMapsFile {
  my $file = getPluginConf('GeneratedMaps')->{mapsFile};
  open my $handle, '<:raw', $file or return {};
  my $text = do { local $/ = undef; <$handle> };
  return eval { decode_json($text) } // {};
}

sub setMapStartBoxes {
  my (undef, $r_knownBoxes, $mapName, $nbTeams) = @_;
  my $r_ownBoxes = readMapsFile()->{boxes}{$mapName} // [];
  return [1, [@{$r_ownBoxes}[0 .. $nbTeams - 1]]] if @{$r_ownBoxes} >= $nbTeams;
  return 0 if @{$r_knownBoxes};
  return [1, [@OPPOSITE_SIDES]] if $nbTeams <= 2;
  return [1, [map { $CORNERS[$_] // $WHOLE_MAP } 0 .. $nbTeams - 1]] if $nbTeams <= 4;
  return [1, [($WHOLE_MAP) x $nbTeams]];
}

# A new map has to wait until SPADS has found it, and any map until the game is over.
sub showChosenMap {
  my $self = getPlugin('GeneratedMaps');
  my $r_content = readMapsFile();
  my $r_chosen = $r_content->{chosen} // return;
  return if $r_chosen->{number} == $self->{shownChoice} || getLobbyState() < 6 || getSpringInterface()->getState() != 0;
  return unless grep { $_ eq $r_chosen->{name} } values %{getSpadsConfFull()->{maps}};
  $self->{shownChoice} = $r_chosen->{number};
  my $botName = getSpadsConf()->{lobbyLogin};
  my $nbTeams = @{$r_content->{boxes}{$r_chosen->{name}} // []};
  ::executeCommand('battle', $botName, ['set', 'nbTeams', $nbTeams]) if $nbTeams > 0 && $nbTeams != getSpadsConf()->{nbTeams};
  ::executeCommand('battle', $botName, ['set', 'map', $r_chosen->{name}]);
}

1;
